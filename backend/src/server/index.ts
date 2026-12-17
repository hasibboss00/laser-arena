import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { attachMultiplayer, roomCount } from './multiplayer.js';

const port = Number(process.env.PORT ?? 4000);
const allowedOrigins = (process.env.CLIENT_ORIGIN ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = express();
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed'));
    },
  }),
);
app.use(express.json({ limit: '64kb' }));

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: allowedOrigins, methods: ['GET', 'POST'] },
  maxHttpBufferSize: 64 * 1024,
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'laser-arena-server', playersOnline: io.engine.clientsCount });
});

app.get('/api/status', (_req, res) => {
  res.json({ ok: true, playersOnline: io.engine.clientsCount, rooms: roomCount() });
});

attachMultiplayer(io);

io.on('connection', (socket) => {
  socket.emit('server:ready', { id: socket.id, playersOnline: io.engine.clientsCount });
  socket.on('client:ping', (sentAt: number) => {
    socket.emit('server:pong', { sentAt, serverAt: Date.now() });
  });
});

httpServer.listen(port, () => {
  console.log(`LASER ARENA server listening on port ${port}`);
});
