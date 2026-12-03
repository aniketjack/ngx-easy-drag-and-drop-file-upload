// Demo server: serves the built demo app and mock upload endpoints.
// Endpoints: POST /api/upload (server/llm), POST /api/sign (s3/azure), PUT /storage/* (signed),
// PUT /cdn/* (cdn). Names containing "flaky" fail once with HTTP 503, to exercise retries.
import http from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 4300);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist', 'demo', 'browser');
const STORE = path.join(ROOT, 'dist', 'demo-storage');
const failedOnce = new Set();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Reads the request in small chunks with a pause, so upload progress is visible in the demo.
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
    await sleep(40);
  }
  return Buffer.concat(chunks);
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function store(relPath, body) {
  const full = path.join(STORE, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, body);
}

function multipartFileName(buffer) {
  const head = buffer.subarray(0, 1024).toString('latin1');
  const match = head.match(/filename="([^"]+)"/);
  return match ? match[1] : 'upload.bin';
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);

    if (req.method === 'POST' && pathname === '/api/upload') {
      const body = await readBody(req);
      const name = multipartFileName(body);
      if (name.includes('flaky') && !failedOnce.has(name)) {
        failedOnce.add(name);
        return json(res, 503, { error: 'Temporarily unavailable, try again' });
      }
      await store(`server/${name}`, body);
      return json(res, 200, { name, size: body.length, url: `/files/server/${encodeURIComponent(name)}` });
    }

    if (req.method === 'POST' && pathname === '/api/sign') {
      const { key, type } = JSON.parse((await readBody(req)).toString());
      return json(res, 200, {
        uploadUrl: `http://localhost:${PORT}/storage/${key}?X-Demo-Signature=signed-for-60s`,
        headers: { 'Content-Type': type || 'application/octet-stream' },
      });
    }

    if (req.method === 'PUT' && pathname.startsWith('/storage/')) {
      await store(pathname.slice('/storage/'.length), await readBody(req));
      res.writeHead(200);
      return res.end();
    }

    if (req.method === 'PUT' && pathname.startsWith('/cdn/')) {
      await store('cdn/' + pathname.slice('/cdn/'.length), await readBody(req));
      res.writeHead(201);
      return res.end();
    }

    if (req.method === 'GET' && pathname.startsWith('/files/')) {
      const file = path.join(STORE, pathname.slice('/files/'.length));
      if (!existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200);
      return res.end(await readFile(file));
    }

    // Static demo app, with SPA fallback to index.html.
    const requested = path.join(DIST, pathname === '/' ? 'index.html' : pathname);
    const file = existsSync(requested) && !requested.endsWith(path.sep) ? requested : path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (err) {
    json(res, 500, { error: String(err) });
  }
});

server.listen(PORT, () => console.log(`demo listening on http://localhost:${PORT}`));
