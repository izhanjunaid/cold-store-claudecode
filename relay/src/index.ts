import { handleAdmin } from './admin';
import { handleChat, handleErrorCounts, handleFeedback, type Env } from './relay';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === '/admin' || pathname.startsWith('/admin/')) return handleAdmin(req, env);
    if (req.method === 'POST' && pathname === '/v1/chat') return handleChat(req, env);
    if (req.method === 'POST' && pathname === '/v1/feedback') return handleFeedback(req, env);
    if (req.method === 'POST' && pathname === '/v1/error-counts') return handleErrorCounts(req, env);
    return new Response('Not found', { status: 404 });
  },
};
