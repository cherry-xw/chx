#!/usr/bin/env node
const http = require('http');
const fs = require('node:fs');
const path = require('node:path');
const { loadDesktopConfig, assertProductionReadyConfig } = require('../config');
const { createDesktopApp } = require('../app');

function loadDesktopEnvironment() {
  const file = process.env.DESKTOP_ENV_FILE || path.resolve(process.cwd(), '.env.desktop');
  if (process.env.DESKTOP_ENV_FILE || fs.existsSync(file)) process.loadEnvFile(file);
}

function startDesktopServer(overrides = {}) {
  const config = loadDesktopConfig(overrides);
  assertProductionReadyConfig(config);

  const app = createDesktopApp({ resolvedConfig: config });
  const server = http.createServer(app);
  server.requestTimeout = config.transferIdleMs + 30000;
  server.headersTimeout = 30000;
  app.locals.wsServer.attachToServer(server);

  server.listen(config.port, config.bindHost, () => {
    console.log(
      `[chery-desktop] listening on http://${config.bindHost}:${config.port}${config.prefix}`
    );
  });

  let stopping = false;
  const gracefulShutdown = () => {
    if (stopping) return;
    stopping = true;
    app.shutdown();
    const forceExit = setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 10000);
    forceExit.unref();
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);

  return { app, server, config };
}

if (require.main === module) {
  try {
    loadDesktopEnvironment();
    startDesktopServer();
  } catch (err) {
    console.error(`[chery-desktop] 启动失败: ${err.message || err}`);
    process.exit(1);
  }
}

module.exports = {
  startDesktopServer,
  loadDesktopEnvironment
};
