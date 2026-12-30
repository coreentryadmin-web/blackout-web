/**
 * The only Discord channels Command Center may show, pinned by channel ID.
 * An allowlist on purpose: log, ticket and private channels are in the same message table, and a
 * renamed or newly created channel must never appear here by accident.
 */
export type ChannelGroup = "alerts" | "everyone" | "vip";
export type CommandChannel = { id: string; name: string; group: ChannelGroup };

export const COMMAND_CHANNELS: readonly CommandChannel[] = [
  { id: "1577463088687612087", name: "chief-alerts", group: "alerts" },
  { id: "1518032707127345223", name: "chiefswifey-alerts", group: "alerts" },
  { id: "1545177362029875290", name: "2k-250k-challenge", group: "alerts" },
  { id: "1519515056423964773", name: "market-talk", group: "everyone" },
  { id: "1504723749034004630", name: "share-profits-and-losses", group: "everyone" },
  { id: "1527723443578077295", name: "thermal", group: "everyone" },
  { id: "1526655578619777166", name: "suggestions", group: "everyone" },
  { id: "1561239087027982376", name: "trade-monkey", group: "vip" },
  { id: "1558964473685999726", name: "swiftx", group: "vip" },
  { id: "1577461568411668480", name: "spy-exe", group: "vip" },
  { id: "1577474755362291782", name: "kitty", group: "vip" },
  { id: "1527719865811599450", name: "alex-ndx-spx-sniper", group: "vip" },
  { id: "1550329914228605018", name: "the-wheel-house", group: "vip" },
  { id: "1506839199784112280", name: "jworx-setups", group: "vip" },
  { id: "1544465601089638400", name: "fntasy-setups", group: "vip" },
];

export const DEFAULT_CHANNEL_ID = "1519515056423964773";

export function findCommandChannel(id: string | null | undefined): CommandChannel | null {
  return COMMAND_CHANNELS.find((c) => c.id === id) ?? null;
}

/** Channels whose posts are read as trades: the alert channels plus every VIP trader's channel. */
export const ALERT_CHANNEL_IDS = COMMAND_CHANNELS.filter((c) => c.group !== "everyone").map((c) => c.id);

/** Alert channels stay read-only here: the alert bot reads posts in them as real trades. */
export const canSendTo = (c: CommandChannel) => c.group !== "alerts";
