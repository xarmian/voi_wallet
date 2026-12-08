import type { RequestQueue } from '@/services/walletconnect/requestQueue';
import type { HeadSession, SignRequestSurface } from './headSession';

export function createHostSurface(
  session: HeadSession,
  queue: RequestQueue
): SignRequestSurface {
  return {
    presentReview: (params) => session.presentReview(params),
    presentError: (title, message) => {
      const result = { title, message, tone: 'ended' as const };
      if (!queue.finish(session.item.ref, result))
        queue.amendResult(session.item.ref, result);
      session.end();
    },
    adoptNavigation: () => {},
    takeNext: async (signed) => {
      session.closeInQueue(queue, signed !== undefined, signed);
      session.end();
      return { request: null, remaining: queue.getSnapshot().waiting.length };
    },
    leave: () => {},
  };
}
