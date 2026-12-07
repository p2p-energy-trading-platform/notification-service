export class NotificationNotFoundError extends Error {
  override name = 'NotificationNotFoundError';

  constructor() {
    super('Notification not found');
  }
}

export class InvalidCursorError extends Error {
  override name = 'InvalidCursorError';

  constructor() {
    super('Invalid cursor');
  }
}
