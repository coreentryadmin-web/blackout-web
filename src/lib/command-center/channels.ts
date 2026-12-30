/**
 * The only Discord channels Command Center may show, pinned by channel ID.
 * An allowlist on purpose: log, ticket and private channels are in the same message table, and a
 * renamed or newly created channel must never appear here by accident.
 */
export type ChannelGroup = "alerts" | "everyone" | "vip";
export type CommandChannel = {
  id: string;
  name: string;
  group: ChannelGroup;
  /** Who trades in this channel. Channels with a trader are read for trades. */
  trader?: string;
  /** This trader writes entries as a bare "SPX 7100P @ 1.10". Elsewhere that is only talk. */
  bareEntries?: boolean;
};

export const COMMAND_CHANNELS: readonly CommandChannel[] = [
  { id: "1577463088687612087", name: "chief-alerts", group: "alerts", trader: "Chief" },
  { id: "1545177362029875290", name: "2k-250k-challenge", group: "alerts", trader: "$250K Challenge" },
  { id: "1518032707127345223", name: "chiefswifey-alerts", group: "alerts", trader: "Chiefswifey" },
  { id: "1561239087027982376", name: "trade-monkey", group: "vip", trader: "Trade Monkey" },
  { id: "1558964473685999726", name: "swiftx", group: "vip", trader: "Swift" },
  { id: "1527719865811599450", name: "alex-ndx-spx-sniper", group: "vip", trader: "Alex" },
  { id: "1506839199784112280", name: "jworx-setups", group: "vip", trader: "JWorX" },
  { id: "1544465601089638400", name: "fntasy-setups", group: "vip", trader: "Fntasy" },
  { id: "1577461568411668480", name: "spy-exe", group: "vip", trader: "spy.exe", bareEntries: true },
  { id: "1577474755362291782", name: "kitty", group: "vip", trader: "Kitty" },
  { id: "1550329914228605018", name: "the-wheel-house", group: "vip", trader: "Wheel House" },
  { id: "1519515056423964773", name: "market-talk", group: "everyone" },
  { id: "1504723749034004630", name: "share-profits-and-losses", group: "everyone" },
  { id: "1527723443578077295", name: "thermal", group: "everyone" },
  { id: "1526655578619777166", name: "suggestions", group: "everyone" },
];

export const TRADERS = COMMAND_CHANNELS.filter((c) => c.trader);

export function findCommandChannel(id: string | null | undefined): CommandChannel | null {
  return COMMAND_CHANNELS.find((c) => c.id === id) ?? null;
}

/** Alert channels stay read-only here: the alert bot reads posts in them as real trades. */
export const canSendTo = (c: CommandChannel) => c.group !== "alerts";
