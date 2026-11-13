#!/usr/bin/env node
const { loadDesktopConfig, assertProductionReadyConfig } = require('../config');
const { loadDesktopEnvironment } = require('./www');

if (require.main === module) {
  try {
    loadDesktopEnvironment();
    const config = loadDesktopConfig();
    assertProductionReadyConfig(config);
    console.log(JSON.stringify({ valid: true, bindHost: config.bindHost, port: config.port,
      frontendOrigin: config.frontendOrigin, sqlitePath: config.sqlitePath,
      allowedTargetRuleCount: config.sshAllowedTargets.length,
      sshTargetMode: config.sshTargetMode, protectedEndpointCount: config.sshProtectedEndpoints.length,
      note: '格式预检通过；未启动服务或连接目标，不代表环境验收通过' }, null, 2));
  } catch (err) {
    console.error(`桌面配置预检失败：${err.message}`);
    process.exitCode = 1;
  }
}
