const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

const PORT = process.env.PORT || 4000;
const AUTH_SECRET = process.env.RELAY_SECRET || 'mastersecret';

// Active tunnel connections mapped by orgId
const tunnels = new Map(); // orgId -> { ws, pendingRequests: Map(req_id -> res) }

// Request size limit (10MB)
const MAX_REQUEST_SIZE_BYTES = 10 * 1024 * 1024; 

// Middleware to capture raw request body for proxying
app.use(express.raw({ type: '*/*', limit: '10mb' }));

// 1. WebSocket upgrade with authorization
server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname === '/tunnel/register') {
    const orgId = url.searchParams.get('orgId');
    const secret = url.searchParams.get('secret');

    if (!orgId || secret !== AUTH_SECRET) {
      console.log(`[Relay] Connection rejected for orgId: ${orgId}. Invalid secret.`);
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, orgId);
    });
  } else {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  }
});

// Handle WebSocket connections
wss.on('connection', (ws, request, orgId) => {
  console.log(`[Relay] New office PC connection registered for organization: ${orgId}`);

  // Disconnect existing socket for this orgId if any
  if (tunnels.has(orgId)) {
    const oldTunnel = tunnels.get(orgId);
    console.log(`[Relay] Disconnecting old connection for organization: ${orgId}`);
    oldTunnel.ws.close();
  }

  // Register new connection
  tunnels.set(orgId, {
    ws,
    pendingRequests: new Map(),
    connectedAt: Date.now(),
    lastHeartbeat: Date.now()
  });

  // Setup Heartbeat Ping/Pong
  const pingInterval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.ping();
    }
  }, 25000);

  ws.on('pong', () => {
    const t = tunnels.get(orgId);
    if (t) t.lastHeartbeat = Date.now();
  });

  // Handle messages from the office PC client
  ws.on('message', (messageStr) => {
    try {
      const msg = JSON.parse(messageStr);
      if (msg.type === 'response') {
        const t = tunnels.get(orgId);
        if (t) {
          const pending = t.pendingRequests.get(msg.req_id);
          if (pending) {
            t.pendingRequests.delete(msg.req_id);
            clearTimeout(pending.timeout);

            // Send response back to the waiting HTTP request
            const res = pending.res;
            res.status(msg.status);
            Object.entries(msg.headers || {}).forEach(([k, v]) => {
              if (k.toLowerCase() !== 'transfer-encoding' && k.toLowerCase() !== 'connection') {
                res.setHeader(k, v);
              }
            });
            res.send(Buffer.from(msg.body, 'utf-8'));
          }
        }
      }
    } catch (e) {
      console.error('[Relay] Error parsing socket frame:', e);
    }
  });

  ws.on('close', () => {
    console.log(`[Relay] Office PC socket closed for organization: ${orgId}`);
    clearInterval(pingInterval);
    const t = tunnels.get(orgId);
    if (t) {
      t.pendingRequests.forEach((p) => {
        clearTimeout(p.timeout);
        p.res.status(502).json({ error: 'Office PC disconnected during execution.' });
      });
      tunnels.delete(orgId);
    }
  });

  ws.on('error', (err) => {
    console.error(`[Relay] Socket error on orgId ${orgId}:`, err);
  });
});

// Helper: queue/wait mechanism for brief outages (5s max)
function waitForTunnel(orgId, retries = 5) {
  return new Promise((resolve) => {
    const check = () => {
      if (tunnels.has(orgId) && tunnels.get(orgId).ws.readyState === WebSocket.OPEN) {
        resolve(tunnels.get(orgId));
      } else if (retries > 0) {
        setTimeout(() => {
          retries--;
          check();
        }, 1000);
      } else {
        resolve(null);
      }
    };
    check();
  });
}

// 2. Intercept public HTTP traffic on /org/:orgId/*
app.all('/org/:orgId/*', async (req, res) => {
  const orgId = req.params.orgId;
  const subPath = req.params[0] || '';
  const queryString = req.url.split('?')[1] || '';
  const fullPath = subPath + (queryString ? `?${queryString}` : '');

  // Guard: Request payload size check
  if (req.body && req.body.length > MAX_REQUEST_SIZE_BYTES) {
    return res.status(413).json({ error: 'Payload too large. Max 10MB limit.' });
  }

  // Attempt to get active tunnel, waiting up to 5s for brief reconnections
  const tunnel = await waitForTunnel(orgId);
  if (!tunnel) {
    return res.status(503).json({ error: 'Office PC is offline or connection is lost. Please make sure the server is running.' });
  }

  const reqId = crypto.randomUUID();
  const bodyText = req.body instanceof Buffer ? req.body.toString('utf-8') : '';

  // Clean request headers (forward only needed ones to local server)
  const cleanHeaders = {};
  Object.entries(req.headers).forEach(([k, v]) => {
    if (k.toLowerCase() !== 'host' && k.toLowerCase() !== 'connection') {
      cleanHeaders[k] = v;
    }
  });

  const requestFrame = {
    type: 'request',
    req_id: reqId,
    method: req.method,
    url: '/' + fullPath,
    headers: cleanHeaders,
    body: bodyText
  };

  const timeout = setTimeout(() => {
    const t = tunnels.get(orgId);
    if (t) {
      const pending = t.pendingRequests.get(reqId);
      if (pending) {
        t.pendingRequests.delete(reqId);
        res.status(504).json({ error: 'Gateway Timeout: Local office PC did not respond.' });
      }
    }
  }, 15000);

  // Store in pending queue
  tunnel.pendingRequests.set(reqId, { res, timeout });

  // Send request frame down WS to local PC
  tunnel.ws.send(JSON.stringify(requestFrame), (err) => {
    if (err) {
      clearTimeout(timeout);
      tunnel.pendingRequests.delete(reqId);
      res.status(502).json({ error: 'Failed to transmit request over tunnel connection.' });
    }
  });
});

app.get('/', (req, res) => {
  res.json({
    status: 'Cloud Relay Active',
    activeTunnels: Array.from(tunnels.keys()),
    timestamp: Date.now()
  });
});

server.listen(PORT, () => {
  console.log(`========================================`);
  console.log(`CashBook Cloud Relay Server running on port ${PORT}`);
  console.log(`WebSocket Endpoint: ws://localhost:${PORT}/tunnel/register`);
  console.log(`HTTP org routing path: http://localhost:${PORT}/org/{orgId}/`);
  console.log(`========================================`);
});
