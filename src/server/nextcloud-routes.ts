import { type Request, Router } from 'express';
import { z } from 'zod';
import { type NextcloudTasks, PlanUnavailable, taskListSchema, taskPlanSchema } from '../tools/nextcloud.js';
import { asyncHandler } from './async-handler.js';

const listQuery = taskListSchema
  .extend({ limit: z.string().regex(/^\d+$/).transform(Number).optional() })
  .pipe(taskListSchema);
const confirmSchema = z.strictObject({ planId: z.uuid() });

export function createNextcloudRouter(tasks?: NextcloudTasks): Router {
  const router = Router();
  router.use('/nextcloud', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const id: unknown = res.locals.admin?.id;
    if ((typeof id !== 'string' || !id.trim()) && (typeof id !== 'number' || !Number.isSafeInteger(id))) {
      return res.status(403).json({ error: 'Admin identity required' });
    }
    next();
  });

  router.get('/nextcloud/status', (_req, res) => {
    res.json({ enabled: tasks?.isEnabled() ?? false });
  });

  function operation(run: (client: NextcloudTasks, req: Request, admin: string) => Promise<unknown>) {
    return asyncHandler(async (req, res) => {
      if (!tasks?.isEnabled()) return res.status(503).json({ error: 'Nextcloud tasks are not configured' });
      try {
        res.json(await run(tasks, req, String(res.locals.admin.id)));
      } catch (error) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid task request' });
        if (error instanceof PlanUnavailable) return res.status(409).json({ error: 'Plan unavailable or expired' });
        res.status(502).json({ error: 'Nextcloud request failed' });
      }
    });
  }

  router.get(
    '/nextcloud/calendars',
    operation(async (client) => ({ calendars: await client.listCalendars() })),
  );
  router.get(
    '/nextcloud/tasks',
    operation(async (client, req) => {
      const { calendar, limit } = listQuery.parse(req.query);
      return { tasks: await client.listTasks(calendar, limit) };
    }),
  );
  router.post(
    '/nextcloud/plan',
    operation(async (client, req, admin) => {
      const { method, args } = taskPlanSchema.parse(req.body);
      return client.planWrite(admin, method, args);
    }),
  );
  router.post(
    '/nextcloud/confirm',
    operation(async (client, req, admin) => {
      const { planId } = confirmSchema.parse(req.body);
      return { result: await client.confirmWrite(admin, planId) };
    }),
  );
  return router;
}
