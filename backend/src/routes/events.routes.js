import { Router } from 'express';
import { findEventById, listEvents } from '../stores/event.store.js';

const router = Router();

router.get('/', (req, res) => {
  const events = listEvents();
  res.json({ events, count: events.length });
});

router.get('/:id', (req, res) => {
  const event = findEventById(req.params.id);

  if (!event) {
    return res.status(404).json({
      status: 'error',
      message: 'Webhook event not found.',
    });
    
  }

  res.json({ event });
});

export default router;
