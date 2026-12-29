import type { MessageInitShape } from '@bufbuild/protobuf';
import {
  Channel as ProtoChannel,
  type PreferencesSchema,
  type UpdatePreferencesRequest,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';

import type { Channel } from './defaults.js';
import type { PreferenceGrid, UpdatePreferencesInput } from './preferences.js';

const TO_PROTO: Record<Channel, ProtoChannel> = {
  in_app: ProtoChannel.IN_APP,
  email: ProtoChannel.EMAIL,
  push: ProtoChannel.PUSH,
};

const FROM_PROTO: Partial<Record<ProtoChannel, Channel>> = {
  [ProtoChannel.IN_APP]: 'in_app',
  [ProtoChannel.EMAIL]: 'email',
  [ProtoChannel.PUSH]: 'push',
};

export function toProto(grid: PreferenceGrid): MessageInitShape<typeof PreferencesSchema> {
  return {
    ...grid,
    preferences: grid.preferences.map((item) => ({ ...item, channel: TO_PROTO[item.channel] })),
  };
}

// Unknown channels (e.g. UNSPECIFIED) are passed on as-is, so the schema rejects them.
export function fromProto(request: UpdatePreferencesRequest): UpdatePreferencesInput {
  return {
    preferences: request.preferences.map((item) => ({
      category: item.category as UpdatePreferencesInput['preferences'][number]['category'],
      channel: FROM_PROTO[item.channel] ?? (`channel ${item.channel}` as Channel),
      enabled: item.enabled,
    })),
    locale: request.locale, 
    timeZone: request.timeZone,
    quietHoursFrom: request.quietHoursFrom, 
    quietHoursTo: request.quietHoursTo,
  };
}
