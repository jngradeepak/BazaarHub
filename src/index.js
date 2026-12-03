import http from 'node:http';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3000;
const server = http.createServer(createApp());

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${PORT} is already in use. Stop the existing process or run with another port (e.g. $env:PORT=3001; npm start).`,
    );
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});
