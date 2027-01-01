import { Counter, Histogram, Registry, collectDefaultMetrics } from '@prometheus-io/client';

export const metricsRegistry = new Registry();

// Node.js process metrics: CPU, memory, event loop lag, GC.
collectDefaultMetrics({
  register: metricsRegistry,
});

export const httpRequestsTotal = new Counter({
  name: 'notification_http_requests_total',
  help: 'Total HTTP requests handled by the notification service',
  labelNames: ['method', 'route', 'status_code'],
  registers: [metricsRegistry],
});

export const httpRequestDuration = new Histogram({
  name: 'notification_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route'],
  registers: [metricsRegistry],
});

export const eventsConsumedTotal = new Counter({
  name: 'notification_events_consumed_total',
  help: 'Kafka records consumed, by result (ok, skipped, dlq)',
  labelNames: ['topic', 'result'],
  registers: [metricsRegistry],
});

export const eventProcessingRetriesTotal = new Counter({
  name: 'notification_event_processing_retries_total',
  help: 'Kafka records retried after a transient error (e.g. PostgreSQL down)',
  labelNames: ['topic'],
  registers: [metricsRegistry],
});

export const deliveriesTotal = new Counter({
  name: 'notification_deliveries_total',
  help: 'Delivery attempts, by channel and result (sent, skipped, delayed, retried, failed)',
  labelNames: ['channel', 'result'],
  registers: [metricsRegistry],
});

export const deliveriesReapedTotal = new Counter({
  name: 'notification_deliveries_reaped_total',
  help: 'Delivery jobs found stuck in processing after their lock expired',
  registers: [metricsRegistry],
});

export const realtimeEventsTotal = new Counter({
  name: 'notification_realtime_events_total',
  help: 'Realtime user events sent to Kafka, by type and result (published, failed)',
  labelNames: ['type', 'result'],
  registers: [metricsRegistry],
});
