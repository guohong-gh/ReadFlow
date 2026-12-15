#!/usr/bin/env node
/**
 * 本地 OpenAI 兼容模拟 Provider。
 * 仅用于自动化验收，不连接任何真实服务。
 *
 * 用法：
 *   node scripts/mock-ai-provider.mjs
 *   MOCK_AI_PORT=8790 node scripts/mock-ai-provider.mjs
 *
 * 支持：
 *   POST /v1/chat/completions  stream=true SSE / stream=false JSON
 *   POST /chat/completions     同上
 *   GET  /health              健康检查
 *
 * 故障注入（放在最后一条 user 内容里）：
 *   BAD_KEY      返回 401
 *   RATE_LIMIT   返回 429
 *   SLOW         每 700ms 发一小段，用于取消测试
 *   TRUNCATE     finish_reason=length
 *   BAD_SSE      发送一条非法 SSE 数据
 *   DROP         发送两段后直接断开连接
 */
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const PORT = Number(process.env.MOCK_AI_PORT || 8788);
const LOG_PATH = resolve(
  process.env.MOCK_AI_LOG || 'artifacts/phase6/mock-ai-requests.log',
);
mkdirSync(dirname(LOG_PATH), { recursive: true });

function logRecord(record) {
  try {
    appendFileSync(LOG_PATH, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    /* 日志失败不影响响应 */
  }
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4_000_000) {
        reject(new Error('request too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolveBody(raw));
    req.on('error', reject);
  });
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function sseHead(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });
  res.flushHeaders?.();
}

function chunkFrame(delta, finishReason = null, extra = {}) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-readflow-mock',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-readflow',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  })}\n\n`;
}

function replyFor(text) {
  if (/BAD_KEY/i.test(text)) return { error: 'bad-key' };
  if (/RATE_LIMIT/i.test(text)) return { error: 'rate-limit' };
  if (/TRUNCATE/i.test(text)) return { truncate: true };
  if (/SLOW/i.test(text)) return { slow: true };
  if (/BAD_SSE/i.test(text)) return { badSse: true };
  if (/DROP/i.test(text)) return { drop: true };
  if (/请翻译|翻译/.test(text)) {
    return { text: '这是一段模拟译文：The selected passage is rendered here as a mock English translation.' };
  }
  if (/请解释|解释/.test(text)) {
    return { text: '这段文字在上下文中起到承接作用。模拟解释：作者先给出判断，再用具体例子补充，重点在于说明观点而非罗列事实。' };
  }
  if (/请总结|总结/.test(text)) {
    return { text: '本段主要讲了三层意思：先提出问题，再交代原因，最后给出作者的判断。模拟总结完成。' };
  }
  return {
    text: '这是模拟 Provider 的流式回答。它用于验证选区上下文、多轮消息、SSE 增量、停止与错误处理；不会访问任何真实模型。',
  };
}

function splitChunks(text, size = 6) {
  const chars = Array.from(text);
  const chunks = [];
  for (let i = 0; i < chars.length; i += size) chunks.push(chars.slice(i, i + size).join(''));
  return chunks;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function streamReply(res, payload, plan) {
  sseHead(res);
  const chunks = splitChunks(plan.text);
  let closed = false;
  res.on('close', () => {
    closed = true;
  });
  try {
    res.write(
      chunkFrame({ role: 'assistant', content: '' }),
    );
    for (const piece of chunks) {
      if (closed) return;
      res.write(chunkFrame({ content: piece }));
      plan.sent = (plan.sent || 0) + 1;
      if (plan.drop && plan.sent >= 2) {
        res.destroy();
        return;
      }
      await sleep(plan.slow ? 700 : 45);
      if (payload.abortAfterMs && Date.now() - plan.startedAt > payload.abortAfterMs) break;
    }
    if (closed) return;
    if (plan.badSse) {
      res.write('data: {not-json}\n\n');
    }
    res.write(
      `data: ${JSON.stringify({
        id: 'chatcmpl-readflow-mock',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'mock-readflow',
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: plan.truncate ? 'length' : 'stop',
          },
        ],
        usage: {
          prompt_tokens: Math.max(1, Math.round(JSON.stringify(payload).length / 4)),
          completion_tokens: chunks.length,
          total_tokens: Math.max(1, Math.round(JSON.stringify(payload).length / 4)) + chunks.length,
        },
      })}\n\n`,
    );
    res.write('data: [DONE]\n\n');
    res.end();
  } catch {
    /* 客户端主动取消时连接可能已关闭 */
  }
}

const server = createServer(async (req, res) => {
  const startedAt = Date.now();
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    });
    res.end();
    return;
  }
  if (req.method === 'GET' && req.url === '/health') {
    json(res, 200, { ok: true, provider: 'readflow-mock', port: PORT });
    return;
  }
  if (req.method !== 'POST') {
    json(res, 405, { error: { message: 'method not allowed' } });
    return;
  }
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch {
    json(res, 400, { error: { message: 'invalid json' } });
    return;
  }
  const authorization = req.headers.authorization || '';
  const bearer = authorization.replace(/^Bearer\s+/i, '');
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');
  const lastText = typeof lastUser?.content === 'string' ? lastUser.content : '';
  const plan = replyFor(lastText);
  logRecord({
    at: new Date().toISOString(),
    method: req.method,
    path: req.url,
    model: payload.model,
    stream: payload.stream === true,
    temperature: payload.temperature,
    maxTokens: payload.max_tokens,
    messages,
    authorizationPresent: authorization.length > 0,
    authorizationLooksLikeMock: bearer === 'mock-key',
    durationMs: Date.now() - startedAt,
  });

  if (bearer === 'bad-key' || plan.error === 'bad-key') {
    json(res, 401, { error: { message: 'mock: invalid api key', type: 'invalid_request_error' } });
    return;
  }
  if (plan.error === 'rate-limit') {
    json(res, 429, { error: { message: 'mock: rate limit exceeded', type: 'rate_limit_error' } });
    return;
  }

  if (payload.stream !== true) {
    json(res, 200, {
      id: 'chatcmpl-readflow-mock',
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: 'mock-readflow',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'pong' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    return;
  }

  await streamReply(res, payload, {
    ...plan,
    text: plan.text || '这是模拟 Provider 的流式回答。',
    slow: plan.slow === true,
    truncate: plan.truncate === true,
    badSse: plan.badSse === true,
    drop: plan.drop === true,
    startedAt,
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-ai] listening http://127.0.0.1:${PORT}/v1`);
  console.log(`[mock-ai] request log ${LOG_PATH}`);
});

server.on('error', (error) => {
  console.error('[mock-ai] server error', error);
  process.exitCode = 1;
});
