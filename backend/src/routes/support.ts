import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { queueNotification } from '../lib/notify';
import { AuthedRequest, requireAuth, requireRole } from '../middleware/auth';

export const supportRouter = Router();
supportRouter.use(requireAuth);

supportRouter.get('/tickets', async (req: AuthedRequest, res, next) => {
  try {
    const isAdmin = req.user!.role === 'ADMIN';
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const tickets = await prisma.supportTicket.findMany({
      where: {
        ...(isAdmin ? {} : { userId: req.user!.sub }),
        ...(status && ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].includes(status) ? { status } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: {
        messages: { orderBy: { createdAt: 'asc' }, take: 100 },
      },
    });
    res.json({
      tickets: tickets.map(t => ({
        ...t,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
        messages: t.messages.map(m => ({ ...m, createdAt: m.createdAt.toISOString() })),
      })),
    });
  } catch (e) { next(e); }
});

supportRouter.post('/tickets', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({
      subject: z.string().trim().min(3).max(160),
      category: z.enum(['ORDER', 'PAYMENT', 'REFUND', 'ACCOUNT', 'SELLER', 'OTHER']).default('ORDER'),
      orderId: z.string().min(1).max(100).optional(),
      message: z.string().trim().min(5).max(2000),
      priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'),
    }).parse(req.body);
    if (body.orderId) {
      const owns = await prisma.order.findFirst({
        where: { id: body.orderId, customerId: req.user!.sub },
        select: { id: true },
      });
      if (!owns && req.user!.role !== 'ADMIN') {
        res.status(404).json({ error: 'Order not found' }); return;
      }
    }
    const ticket = await prisma.supportTicket.create({
      data: {
        userId: req.user!.sub,
        orderId: body.orderId ?? null,
        subject: body.subject,
        category: body.category,
        priority: body.priority,
        messages: {
          create: {
            senderId: req.user!.sub,
            senderRole: req.user!.role,
            body: body.message,
          },
        },
      },
      include: { messages: true },
    });
    res.status(201).json({ ticket });
  } catch (e) { next(e); }
});

supportRouter.post('/tickets/:id/messages', async (req: AuthedRequest, res, next) => {
  try {
    const body = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: String(req.params.id) } });
    if (!ticket) { res.status(404).json({ error: 'Ticket not found' }); return; }
    if (ticket.userId !== req.user!.sub && req.user!.role !== 'ADMIN') {
      res.status(403).json({ error: 'Forbidden' }); return;
    }
    const msg = await prisma.$transaction(async tx => {
      const created = await tx.supportMessage.create({
        data: {
          ticketId: ticket.id,
          senderId: req.user!.sub,
          senderRole: req.user!.role,
          body: body.body,
        },
      });
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: { updatedAt: new Date(), ...(req.user!.role === 'ADMIN' && ticket.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}) },
      });
      if (req.user!.role === 'ADMIN' && ticket.userId !== req.user!.sub) {
        await queueNotification(tx, {
          userId: ticket.userId,
          orderId: ticket.orderId,
          template: 'TICKET_REPLIED',
          payload: { ticketId: ticket.id },
        });
      }
      return created;
    });
    res.status(201).json({ message: msg });
  } catch (e) { next(e); }
});

supportRouter.patch('/tickets/:id', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const body = z.object({
      status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']).optional(),
      priority: z.enum(['LOW', 'NORMAL', 'HIGH']).optional(),
    }).parse(req.body);
    const updated = await prisma.supportTicket.update({
      where: { id: String(req.params.id) },
      data: body,
    });
    res.json({ ticket: updated });
  } catch (e) { next(e); }
});
