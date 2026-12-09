import type {IncomingMessage, ServerResponse} from 'http';
import {createExpressApp} from '../server.ts';

let appPromise: ReturnType<typeof createExpressApp> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!appPromise) {
      appPromise = createExpressApp({enableStaticAndVite: false});
    }
    const app = await appPromise;
    return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
  } catch (err) {
    appPromise = null;
    console.error('Serverless initialization error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ok: false, message: 'Server initialization error.'}));
    }
  }
}
