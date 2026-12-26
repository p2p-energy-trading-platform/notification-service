import { z } from 'zod';

import type { DbClient } from '../../infrastructure/database/client.js';

export const PLATFORMS = ['ios', 'android'] as const;
export type Platform = (typeof PLATFORMS)[number];

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null);

export const pushTokenSchema = z.object({
  installationId: z.string().trim().min(1).max(200), // e.g. 'b6f1c2e0-...'
  expoToken: z
    .string()
    .trim()
    .max(200)
    .regex(/^Expo(nent)?PushToken\[[^\]]+\]$/, 'must be an Expo push token'), // e.g. 'ExponentPushToken[xxxx]'
  platform: z.enum(PLATFORMS),
  appVersion: optionalText(50), // e.g. '1.4.0'
  deviceName: optionalText(100), // e.g. "Aisha's iPhone"
});

export type PushTokenInput = z.input<typeof pushTokenSchema>;

export async function registerPushToken(
  sql: DbClient,
  userId: string,
  input: PushTokenInput,
): Promise<void> {
  const token = pushTokenSchema.parse(input);

  await sql.begin(async (tx) => {
    await tx`
      DELETE FROM push_tokens
      WHERE expo_token = ${token.expoToken} AND installation_id <> ${token.installationId}
    `;

    await tx`
      INSERT INTO push_tokens
        (user_id, installation_id, expo_token, platform, app_version, device_name)
      VALUES (
        ${userId}, ${token.installationId}, ${token.expoToken}, ${token.platform},
        ${token.appVersion}, ${token.deviceName}
      )
      ON CONFLICT (installation_id) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        expo_token = EXCLUDED.expo_token,
        platform = EXCLUDED.platform,
        app_version = EXCLUDED.app_version,
        device_name = EXCLUDED.device_name,
        is_active = true,
        last_seen_at = now(),
        deactivated_at = NULL
    `;
  });
}

export async function unregisterPushToken(
  sql: DbClient,
  userId: string,
  installationId: string,
): Promise<void> {
  await sql`
    UPDATE push_tokens
    SET is_active = false, deactivated_at = now()
    WHERE installation_id = ${installationId} AND user_id = ${userId} AND is_active
  `;
}
