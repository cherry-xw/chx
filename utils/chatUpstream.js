const { readFile } = require('node:fs/promises');
const createError = require('http-errors');

const MAX_BODY_BYTES = 512 * 1024;
const MAX_LINE_LENGTH = 256 * 1024;
const CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg'];

const errorMessages = {
  model_unavailable: '聊天服务暂不可用',
  capabilities_changed: '可用模型或设置已变化，请重新选择',
  unsupported_options: '当前模型不支持本次设置',
  input_too_large: '本轮问题超过模型输入上限',
  image_too_large: '图片超过上传大小限制',
  invalid_image: '图片无效，仅支持静态 PNG 和 JPEG',
  image_unavailable: '图片已过期或不可用，请移除后重新添加',
  image_unsupported: '当前模型不支持图片，请切换模型',
  busy: '模型当前繁忙，请稍后重试',
  unexpected_tool: '模型请求了未获准的工具',
  invalid_output: '模型返回了无效的结果',
  interrupted: '连接中断，已保存接收的内容',
  timeout: '等待回复超时',
  stopped: '请求已停止',
  conflict: '请求发生冲突，请检查当前会话',
  not_found: '回复节点不存在',
  history_cleared: '历史数据已被清除',
  request_unknown: '尚未找到原请求'
};

function chatError(status, code) {
  return createError(status, errorMessages[code] ?? '聊天请求失败', { chatCode: code });
}

function publicCapabilities(value) {
  const isId = id => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id);
  const options = items => {
    if (!Array.isArray(items) || items.length > 100) throw chatError(502, 'model_unavailable');
    const seen = new Set();
    return items.map(item => {
      if (!isId(item?.id) || seen.has(item.id) || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 100) {
        throw chatError(502, 'model_unavailable');
      }
      seen.add(item.id);
      return { id: item.id, label: item.label };
    });
  };
  if (!isId(value?.version)) throw chatError(502, 'model_unavailable');
  const models = options(value.models).map((item, index) => {
    const model = value.models[index];
    const thinking = options(model.thinking);
    const hasLevel = id => thinking.some(level => level.id === id);
    if (typeof model.search !== 'boolean' || (thinking.length ? !hasLevel(model.defaultThinkingId) : model.defaultThinkingId !== null)) {
      throw chatError(502, 'model_unavailable');
    }
    const searchThinkingIds = model.searchThinkingIds;
    if (searchThinkingIds !== undefined && (!Array.isArray(searchThinkingIds) || !searchThinkingIds.every(hasLevel))) {
      throw chatError(502, 'model_unavailable');
    }
    return { ...item, thinking, defaultThinkingId: model.defaultThinkingId, search: model.search, searchThinkingIds,
      ...(model.image === true ? { image: true } : {}) };
  });
  if (models.length ? !models.some(model => model.id === value.defaultModelId) : value.defaultModelId !== null) {
    throw chatError(502, 'model_unavailable');
  }
  const images = value.images;
  if (images && (!Number.isSafeInteger(images.maxCount) || images.maxCount < 1 || images.maxCount > 4 ||
    !Number.isSafeInteger(images.maxBytes) || images.maxBytes < 1 || images.maxBytes > CHAT_IMAGE_BYTES ||
    !Array.isArray(images.types) || !images.types.length || !images.types.every(type => CHAT_IMAGE_TYPES.includes(type)))) {
    throw chatError(502, 'model_unavailable');
  }
  return { version: value.version, defaultModelId: value.defaultModelId, models,
    ...(images ? { images: { maxCount: images.maxCount, maxBytes: images.maxBytes, types: images.types } } : {}) };
}

function publicStep(step) {
  const validString = (value, max) => typeof value === 'string' && value.length <= max;
  if (!validString(step?.id, 100) || !step.id || !validString(step.title, 100) || !validString(step.summary, 1000) ||
      !['running', 'completed', 'empty', 'failed', 'stopped'].includes(step.state) ||
      (step.detail !== undefined && !validString(step.detail, 20_000)) ||
      (step.sources !== undefined && (!Array.isArray(step.sources) || step.sources.length > 10))) {
    throw chatError(502, 'invalid_output');
  }
  const sources = step.sources?.map(source => {
    if (!validString(source?.title, 1024)) throw chatError(502, 'invalid_output');
    let url;
    if (typeof source.url === 'string') {
      try {
        const parsed = new URL(source.url);
        if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password) url = parsed.href;
      } catch { /* Keep readable titles for invalid links. */ }
    }
    return { title: source.title, url };
  });
  return { id: step.id, title: step.title, summary: step.summary, state: step.state, detail: step.detail, sources };
}

async function* parseLines(body) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      if (end > MAX_LINE_LENGTH) throw chatError(502, 'invalid_output');
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      yield JSON.parse(line);
    }
    if (pending.length > MAX_LINE_LENGTH) throw chatError(502, 'invalid_output');
  }
  if (pending || decoder.decode()) throw chatError(502, 'interrupted');
}

async function readBytes(response, limit) {
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body ?? []) {
    length += chunk.byteLength;
    if (length > limit) throw chatError(502, 'model_unavailable');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(response, limit = MAX_BODY_BYTES) {
  return JSON.parse((await readBytes(response, limit)).toString('utf8'));
}

function createChatUpstream({ url, tokenFile, fetchImpl = fetch }) {
  async function request(path, signal, body, contentType = 'application/json') {
    let address;
    try { address = new URL(url); } catch { throw chatError(503, 'model_unavailable'); }
    if (address.protocol !== 'https:' || address.username || address.password || address.pathname !== '/' || address.search || address.hash || !tokenFile) {
      throw chatError(503, 'model_unavailable');
    }
    try {
      const token = (await readFile(tokenFile, { encoding: 'utf8', signal })).trim();
      if (!/^[\w-]{32,256}$/.test(token)) throw chatError(503, 'model_unavailable');
      return await fetchImpl(new URL(`/internal/site-chat/v1/${path}`, address), {
        method: body ? 'POST' : 'GET', signal, redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': contentType } : {}) }, body
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error.chatCode) throw error;
      throw chatError(503, 'model_unavailable');
    }
  }

  async function capabilities(signal) {
    try {
      const response = await request('capabilities', signal);
      if (!response.ok) {
        await response.body?.cancel();
        throw chatError(503, 'model_unavailable');
      }
      return publicCapabilities(await readJson(response));
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error.chatCode) throw error;
      throw chatError(503, 'model_unavailable');
    }
  }

  async function history(owner, operation, signal = AbortSignal.timeout(15_000)) {
    let response;
    try {
      response = await request('history', signal, JSON.stringify({ owner, operation }));
    } catch (error) {
      if (signal.aborted && operation.action === 'events') throw error;
      throw createError(502, '暂时无法连接聊天服务');
    }
    if (!response.ok) {
      const failure = await readJson(response).catch(() => null);
      const code = Object.hasOwn(errorMessages, failure?.code) ? failure.code : 'model_unavailable';
      throw chatError(response.status, code);
    }
    if (operation.action === 'events') {
      if (!response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        throw chatError(502, 'invalid_output');
      }
      return response.body;
    }
    if (operation.action === 'readImage') {
      const type = response.headers.get('content-type');
      if (!CHAT_IMAGE_TYPES.includes(type)) {
        await response.body?.cancel();
        throw chatError(502, 'invalid_output');
      }
      return { type, data: await readBytes(response, CHAT_IMAGE_BYTES) };
    }
    return readJson(response, 32 * 1024 * 1024);
  }

  async function uploadImage(owner, name, bytes, signal) {
    const response = await request('history', signal, JSON.stringify({ owner, name, data: bytes.toString('base64') }),
      'application/vnd.chery.site-image+json');
    if (!response.ok) {
      const failure = await readJson(response).catch(() => null);
      throw chatError(response.status, Object.hasOwn(errorMessages, failure?.code) ? failure.code : 'model_unavailable');
    }
    return readJson(response);
  }

  async function* generate(input, signal) {
    const { modelLabel, messages: path, ...options } = input;
    const messages = path.slice();
    const encoded = () => JSON.stringify({ ...options, messages });
    let body = encoded();
    let omitted = 0;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      const lengths = messages.map(message => Buffer.byteLength(JSON.stringify(message)) + 1);
      let bytes = Buffer.byteLength(body);
      while (bytes > MAX_BODY_BYTES && omitted * 2 < messages.length - 1) {
        bytes -= lengths[omitted * 2] + lengths[omitted * 2 + 1];
        omitted++;
      }
      messages.splice(0, omitted * 2);
      body = encoded();
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw chatError(413, 'input_too_large');
    }
    const response = await request('generate', signal, body);
    if (!response.ok) {
      const failure = await readJson(response).catch(() => null);
      const code = Object.hasOwn(errorMessages, failure?.code) ? failure.code : 'model_unavailable';
      throw chatError([409, 413, 429].includes(response.status) ? response.status : 503, code);
    }
    if (!response.body || !/^application\/x-ndjson(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw chatError(502, 'invalid_output');
    }
    let seq = 0;
    for await (const event of parseLines(response.body)) {
      if (event?.attemptId !== input.attemptId || event.seq !== ++seq || (seq === 1) !== (event.type === 'start')) {
        throw chatError(502, 'invalid_output');
      }
      switch (event.type) {
        case 'start':
          if (event.capabilityVersion !== input.capabilityVersion || event.modelId !== input.modelId ||
              event.thinkingId !== input.thinkingId || event.search !== input.search || event.modelLabel !== modelLabel ||
              !Number.isSafeInteger(event.omittedTurns) || event.omittedTurns < 0 || event.omittedTurns > (messages.length - 1) / 2) {
            throw chatError(502, 'invalid_output');
          }
          yield { type: 'start', omittedTurns: omitted + event.omittedTurns };
          break;
        case 'text':
        case 'thinking':
          if (typeof event.text !== 'string' || !event.text.length || event.text.length > 200_000) throw chatError(502, 'invalid_output');
          yield { type: event.type, text: event.text };
          break;
        case 'step':
          if (!input.search) throw chatError(502, 'invalid_output');
          yield { type: 'step', step: publicStep(event.step) };
          break;
        case 'done':
          if (event.contextEstimate !== undefined) {
            const { tokens, limit } = event.contextEstimate ?? {};
            if (!Number.isSafeInteger(tokens) || tokens <= 0 || !Number.isSafeInteger(limit) || limit <= 0) {
              throw chatError(502, 'invalid_output');
            }
            yield { type: 'done', contextEstimate: { tokens, limit } };
          }
          return;
        case 'error':
          throw chatError(502, Object.hasOwn(errorMessages, event.code) ? event.code : 'model_unavailable');
        default:
          throw chatError(502, 'invalid_output');
      }
    }
    throw chatError(502, 'interrupted');
  }

  return { capabilities, generate, history, uploadImage };
}

module.exports = { CHAT_IMAGE_BYTES, chatError, createChatUpstream };
