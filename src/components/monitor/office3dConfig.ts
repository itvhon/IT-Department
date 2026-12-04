import type { AgentChatId } from '../../types/cmms';
import { saveWorkspacePreferences } from '../../services/preferences';

export type OfficeActivity =
  | 'Idle'
  | 'Working'
  | 'Typing'
  | 'Checking Core'
  | 'Stand-Up'
  | 'Triage'
  | 'Waving'
  | 'Chatting'
  | 'At Spot';

export type StationAccessoryType =
  | 'glasses'
  | 'headset'
  | 'cap'
  | 'visor'
  | 'beanie'
  | 'none';

export type DeskPropType =
  | 'server-mini'
  | 'pm-scanner'
  | 'ticket-phones'
  | 'parts-bin'
  | 'wifi-router'
  | 'comms-radio';

export interface Vec2Pos {
  x: number;
  z: number;
}

export type OfficeLayoutMap = Record<string, Vec2Pos>;

export interface OfficeAgentConfig {
  id: Exclude<AgentChatId, 'all'>;
  name: string;
  shortName: string;
  role: string;
  draggableId: string;
  defaultDeskPos: Vec2Pos;
  seatOffset: { dx: number; dz: number };
  accentHex: string;
  shirtHex: string;
  pantsHex: string;
  hairHex: string;
  skinHex: string;
  accessory: StationAccessoryType;
  propType: DeskPropType;
  idleActivities: [OfficeActivity, OfficeActivity];
  coreOffset: Vec2Pos;
}

export interface OfficePropConfig {
  id: string;
  label: string;
  kind:
    | 'conference-table'
    | 'lounge-sofa'
    | 'coffee-table'
    | 'water-cooler'
    | 'filing-cabinet'
    | 'plant';
  defaultPos: Vec2Pos;
  variant?: number;
}

export const OFFICE_BOUNDS = {
  minX: -12.6,
  maxX: 12.6,
  minZ: -7.8,
  maxZ: 7.8,
  floorWidth: 28,
  floorDepth: 18,
} as const;

export const SERVER_ROOM_ZONE = {
  minX: -13.5,
  maxX: -5.2,
  minZ: -8.5,
  maxZ: -1.2,
  doorWallX: -5.2,
  doorCenterZ: -3.6,
  doorHalfSpan: 1.15,
  outsideDoor: { x: -3.7, z: -3.6 },
  insideDoor: { x: -6.5, z: -3.6 },
} as const;

export const SYNC_CORE_POS: Vec2Pos = { x: -9.6, z: -5.0 };

export const CONFERENCE_STANDUP_OFFSETS: Vec2Pos[] = [
  { x: -1.9, z: -1.45 },
  { x: 0.0, z: -1.75 },
  { x: 1.9, z: -1.45 },
  { x: -1.9, z: 1.45 },
  { x: 0.0, z: 1.75 },
  { x: 1.9, z: 1.45 },
];

export const OFFICE_AGENTS: OfficeAgentConfig[] = [
  {
    id: 'assets-fleet',
    name: 'Asset & Fleet Agent',
    shortName: 'Assets',
    role: 'Hardware Registry & CMMS Snapshot',
    draggableId: 'desk-assets-fleet',
    defaultDeskPos: { x: -1.0, z: -4.4 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#38bdf8',
    shirtHex: '#0284c7',
    pantsHex: '#1e293b',
    hairHex: '#292524',
    skinHex: '#f1c29b',
    accessory: 'glasses',
    propType: 'server-mini',
    idleActivities: ['Working', 'Typing'],
    coreOffset: { x: 2.0, z: -0.9 },
  },
  {
    id: 'preventive-maint',
    name: 'Preventive Maint. Agent',
    shortName: 'PM Ops',
    role: 'Quarterly PM & Condition Audits',
    draggableId: 'desk-preventive-maint',
    defaultDeskPos: { x: 3.8, z: -4.4 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#34d399',
    shirtHex: '#059669',
    pantsHex: '#1f2937',
    hairHex: '#451a03',
    skinHex: '#e5b38a',
    accessory: 'cap',
    propType: 'pm-scanner',
    idleActivities: ['Typing', 'Working'],
    coreOffset: { x: 2.1, z: 0.8 },
  },
  {
    id: 'helpdesk-triage',
    name: 'Helpdesk Triage Agent',
    shortName: 'Helpdesk',
    role: 'Branch Tickets & SLA Escalations',
    draggableId: 'desk-helpdesk-triage',
    defaultDeskPos: { x: 8.6, z: -4.4 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#fb923c',
    shirtHex: '#ea580c',
    pantsHex: '#1e293b',
    hairHex: '#1c1917',
    skinHex: '#d99e75',
    accessory: 'headset',
    propType: 'ticket-phones',
    idleActivities: ['Typing', 'Working'],
    coreOffset: { x: 1.3, z: 1.9 },
  },
  {
    id: 'parts-disposal',
    name: 'Parts & Disposal Agent',
    shortName: 'Parts',
    role: 'Urgent Spares & Asset Turnovers',
    draggableId: 'desk-parts-disposal',
    defaultDeskPos: { x: -1.0, z: 2.8 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#fbbf24',
    shirtHex: '#d97706',
    pantsHex: '#27272a',
    hairHex: '#78350f',
    skinHex: '#f1c29b',
    accessory: 'visor',
    propType: 'parts-bin',
    idleActivities: ['Working', 'Idle'],
    coreOffset: { x: -1.7, z: 1.8 },
  },
  {
    id: 'wifi-portal',
    name: 'Wi-Fi Portal Agent',
    shortName: 'Wi-Fi',
    role: 'Ruijie Voucher Check-Ins',
    draggableId: 'desk-wifi-portal',
    defaultDeskPos: { x: 3.8, z: 2.8 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#a78bfa',
    shirtHex: '#7c3aed',
    pantsHex: '#1e293b',
    hairHex: '#18181b',
    skinHex: '#e8ba93',
    accessory: 'glasses',
    propType: 'wifi-router',
    idleActivities: ['Typing', 'Working'],
    coreOffset: { x: -1.9, z: 0.3 },
  },
  {
    id: 'comms-handover',
    name: 'Comms & Handover Agent',
    shortName: 'Comms',
    role: 'Team Chat & Shared IT Notes',
    draggableId: 'desk-comms-handover',
    defaultDeskPos: { x: 8.6, z: 2.8 },
    seatOffset: { dx: 0, dz: 1.45 },
    accentHex: '#2dd4bf',
    shirtHex: '#0d9488',
    pantsHex: '#1e293b',
    hairHex: '#57534e',
    skinHex: '#dc9f77',
    accessory: 'headset',
    propType: 'comms-radio',
    idleActivities: ['Working', 'Typing'],
    coreOffset: { x: -1.4, z: -1.4 },
  },
];

export const OFFICE_PROPS: OfficePropConfig[] = [
  {
    id: 'prop-conference-table',
    label: 'Stand-Up Table',
    kind: 'conference-table',
    defaultPos: { x: -9.2, z: 4.4 },
  },
  {
    id: 'prop-lounge-sofa',
    label: 'Ops Lounge Sofa',
    kind: 'lounge-sofa',
    defaultPos: { x: 11.7, z: 4.0 },
  },
  {
    id: 'prop-coffee-table',
    label: 'Lounge Coffee Table',
    kind: 'coffee-table',
    defaultPos: { x: 9.8, z: 5.5 },
  },
  {
    id: 'prop-water-cooler',
    label: 'Water Dispenser',
    kind: 'water-cooler',
    defaultPos: { x: 12.2, z: -6.8 },
  },
  {
    id: 'prop-filing-cabinet',
    label: 'PM Filing Cabinet',
    kind: 'filing-cabinet',
    defaultPos: { x: -3.7, z: -7.4 },
  },
  {
    id: 'prop-plant-1',
    label: 'Conference Planter',
    kind: 'plant',
    defaultPos: { x: -4.4, z: 7.5 },
    variant: 0,
  },
  {
    id: 'prop-plant-2',
    label: 'East Corner Planter',
    kind: 'plant',
    defaultPos: { x: 12.6, z: 7.4 },
    variant: 1,
  },
  {
    id: 'prop-plant-3',
    label: 'Partition Fern',
    kind: 'plant',
    defaultPos: { x: -4.3, z: -0.6 },
    variant: 2,
  },
  {
    id: 'prop-plant-4',
    label: 'Back Wall Planter',
    kind: 'plant',
    defaultPos: { x: 12.4, z: -1.4 },
    variant: 0,
  },
];

const LAYOUT_STORAGE_KEY = 'tristellar_office_3d_layout_v1';

export function getDefaultOfficeLayout(): OfficeLayoutMap {
  const layout: OfficeLayoutMap = {};
  for (const agent of OFFICE_AGENTS) {
    layout[agent.draggableId] = { ...agent.defaultDeskPos };
  }
  for (const prop of OFFICE_PROPS) {
    layout[prop.id] = { ...prop.defaultPos };
  }
  return layout;
}

export function clampAndSnapOfficePos(
  draggableId: string,
  x: number,
  z: number
): Vec2Pos {
  const snap = (val: number) => Math.round(val * 4) / 4;
  let sx = Math.max(OFFICE_BOUNDS.minX, Math.min(OFFICE_BOUNDS.maxX, snap(x)));
  let sz = Math.max(OFFICE_BOUNDS.minZ, Math.min(OFFICE_BOUNDS.maxZ, snap(z)));

  // Keep regular office desks/props outside the enclosed Server Room zone
  const inServerRoomX = sx < SERVER_ROOM_ZONE.maxX + 0.6;
  const inServerRoomZ = sz < SERVER_ROOM_ZONE.maxZ + 0.6;
  if (inServerRoomX && inServerRoomZ && draggableId !== 'prop-water-cooler') {
    const pushRight = Math.abs(sx - (SERVER_ROOM_ZONE.maxX + 0.75));
    const pushDown = Math.abs(sz - (SERVER_ROOM_ZONE.maxZ + 0.75));
    if (pushRight <= pushDown) {
      sx = SERVER_ROOM_ZONE.maxX + 0.75;
    } else {
      sz = SERVER_ROOM_ZONE.maxZ + 0.75;
    }
  }

  return { x: snap(sx), z: snap(sz) };
}

export function loadOfficeLayout(): OfficeLayoutMap {
  const defaults = getDefaultOfficeLayout();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return defaults;
    for (const key of Object.keys(defaults)) {
      const candidate = parsed[key] as { x?: unknown; z?: unknown } | undefined;
      if (
        candidate &&
        typeof candidate.x === 'number' &&
        Number.isFinite(candidate.x) &&
        typeof candidate.z === 'number' &&
        Number.isFinite(candidate.z)
      ) {
        defaults[key] = clampAndSnapOfficePos(key, candidate.x, candidate.z);
      }
    }
  } catch {
    // Ignore malformed layout JSON
  }
  return defaults;
}

export function saveOfficeLayout(layout: OfficeLayoutMap, syncRemote = true): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors
  }
  if (syncRemote) {
    void saveWorkspacePreferences({ officeLayout: layout }).catch(() => undefined);
  }
}

export function resetOfficeLayout(): OfficeLayoutMap {
  const defaults = getDefaultOfficeLayout();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  void saveWorkspacePreferences({ officeLayout: defaults }).catch(() => undefined);
  return defaults;
}

export function isInsideServerRoom(x: number, z: number): boolean {
  return (
    x >= SERVER_ROOM_ZONE.minX &&
    x <= SERVER_ROOM_ZONE.maxX &&
    z >= SERVER_ROOM_ZONE.minZ &&
    z <= SERVER_ROOM_ZONE.maxZ
  );
}

/**
 * Generates an obstacle-aware waypoint path between any two coordinates on the HQ floor,
 * routing cleanly through the server room glass doorway when entering/exiting the Sync Core.
 */
export function buildWalkPath3D(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number
): Vec2Pos[] {
  const distSq = (toX - fromX) ** 2 + (toZ - fromZ) ** 2;
  if (distSq < 0.04) return [];

  const fromInServer = isInsideServerRoom(fromX, fromZ);
  const toInServer = isInsideServerRoom(toX, toZ);
  const waypoints: Vec2Pos[] = [];

  if (fromInServer && !toInServer) {
    waypoints.push({ ...SERVER_ROOM_ZONE.insideDoor });
    waypoints.push({ ...SERVER_ROOM_ZONE.outsideDoor });
  } else if (!fromInServer && toInServer) {
    // If coming from far south or crossing north corridor, route cleanly around desks first
    if (fromZ > 0.2) {
      waypoints.push({ x: Math.max(-4.0, Math.min(10.0, fromX)), z: -0.75 });
    }
    waypoints.push({ ...SERVER_ROOM_ZONE.outsideDoor });
    waypoints.push({ ...SERVER_ROOM_ZONE.insideDoor });
  } else if (!fromInServer && !toInServer) {
    // Route through main east-west walkway when shifting between back and front workstation rows
    const crossingRows =
      (fromZ < -1.0 && toZ > 0.5) || (fromZ > 0.5 && toZ < -1.0);
    if (crossingRows) {
      const corridorX = Math.max(-3.6, Math.min(10.5, (fromX + toX) * 0.5));
      waypoints.push({ x: corridorX, z: -0.75 });
    }
  }

  waypoints.push({ x: toX, z: toZ });
  return waypoints;
}

export function getAgentSeatPos(
  agent: OfficeAgentConfig,
  layout: OfficeLayoutMap
): Vec2Pos {
  const desk = layout[agent.draggableId] || agent.defaultDeskPos;
  return {
    x: desk.x + agent.seatOffset.dx,
    z: desk.z + agent.seatOffset.dz,
  };
}

export function getAgentCorePos(agent: OfficeAgentConfig): Vec2Pos {
  const rawX = SYNC_CORE_POS.x + agent.coreOffset.x;
  const rawZ = SYNC_CORE_POS.z + agent.coreOffset.z;
  return {
    x: Math.max(SERVER_ROOM_ZONE.minX + 0.9, Math.min(SERVER_ROOM_ZONE.maxX - 0.8, rawX)),
    z: Math.max(SERVER_ROOM_ZONE.minZ + 1.0, Math.min(SERVER_ROOM_ZONE.maxZ - 0.8, rawZ)),
  };
}

export function getAgentStandupPos(
  agentIndex: number,
  layout: OfficeLayoutMap
): Vec2Pos {
  const tablePos = layout['prop-conference-table'] || { x: -9.2, z: 4.4 };
  const offset =
    CONFERENCE_STANDUP_OFFSETS[agentIndex % CONFERENCE_STANDUP_OFFSETS.length];
  return {
    x: Math.max(OFFICE_BOUNDS.minX + 0.5, Math.min(OFFICE_BOUNDS.maxX - 0.5, tablePos.x + offset.x)),
    z: Math.max(OFFICE_BOUNDS.minZ + 0.5, Math.min(OFFICE_BOUNDS.maxZ - 0.5, tablePos.z + offset.z)),
  };
}
