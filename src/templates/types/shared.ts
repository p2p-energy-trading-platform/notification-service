import { z } from 'zod';

export const id = z.string().min(1);
export const wh = z.number().int().nonnegative();
export const microAed = z.number().int().nonnegative();

export const TRADING_PUSH = { ttlSeconds: 3_600, channelId: 'trading' } as const;
export const VIEW_TRADES = { label: 'View your trades', path: '/history/trades' } as const;
export const VIEW_ORDERS = { label: 'View your orders', path: '/history/orders' } as const;
export const ALL_CHANNELS = ['in_app', 'push', 'email'] as const;
