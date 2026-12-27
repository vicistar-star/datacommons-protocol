import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import pool from './db/pool';
import datasetsRouter, { provenanceRouter } from './api/datasets';
import licensesRouter from './api/licenses';
import queryRouter from './api/query';
import anchorRouter from './api/anchor';

const app = express();
const port = Number(process.env.PORT || 4000);
const isProd = process.env.NODE_ENV === 'production';

// Trust reverse proxy (e.g. nginx / cloud load balancer) for accurate client IPs
app.set('trust proxy', 1);

// Security headers
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  if (isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// CORS
const allowedOrigin = process.env.CORS_ORIGIN || '*';
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type,Authorization,X-Stellar-Address,X-Stellar-Timestamp,X-Stellar-Signature,X-Anchor-Token',
  );
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Sliding-window rate limiter (disabled in test environment)
const rateWindowMs = 60_000;
const rateMax = Number(process.env.RATE_LIMIT_MAX || 120);
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

if (process.env.NODE_ENV !== 'test') {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + rateWindowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > rateMax) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many requests, please try again later.' });
      return;
    }
    next();
  });
}

app.use(express.json({ limit: '1mb' }));

// Health check (verifies PostgreSQL connectivity)
app.get('/health', async (_req: Request, res: Response) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ status: 'ok', db: 'connected' });
  } catch {
    res.status(503).json({ status: 'degraded', db: 'unreachable' });
  }
});

// API routes (matching README API Reference table)
app.use('/datasets', datasetsRouter);
app.use('/licenses', licensesRouter);
app.use('/query', queryRouter);
app.use('/provenance', provenanceRouter);
app.use('/anchor', anchorRouter);

// Global error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({
    error: isProd ? 'Internal server error' : (err.message ?? 'Internal server error'),
  });
});

if (process.env.NODE_ENV !== 'test' && require.main === module) {
  const server = app.listen(port, () => {
    console.log(`Backend API running at http://localhost:${port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await pool.end();
      } catch (err) {
        console.error('Error closing DB pool:', err);
      }
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

export { app };
