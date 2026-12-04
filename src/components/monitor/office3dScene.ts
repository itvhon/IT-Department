import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { StationLiveStatus } from '../../types/cmms';
import type {
  DeskPropType,
  OfficeActivity,
  OfficeAgentConfig,
  OfficePropConfig,
} from './office3dConfig';
import { OFFICE_BOUNDS, SERVER_ROOM_ZONE, SYNC_CORE_POS } from './office3dConfig';

export interface DeskVisualRefs {
  group: THREE.Group;
  chairGroup: THREE.Group;
  selectionRing: THREE.Mesh;
  statusLed: THREE.Mesh;
  statusLedMat: THREE.MeshStandardMaterial;
  screenMat: THREE.MeshStandardMaterial;
  editOutline: THREE.LineSegments;
}

export interface SyncCoreVisualRefs {
  group: THREE.Group;
  crystal: THREE.Mesh;
  crystalMat: THREE.MeshStandardMaterial;
  innerRing: THREE.Mesh;
  outerHalo: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  beaconMat: THREE.MeshStandardMaterial;
  rackLeds: THREE.MeshStandardMaterial[];
}

export interface AgentRigRefs {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Mesh;
  headGroup: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  statusRing: THREE.Mesh;
  statusRingMat: THREE.MeshBasicMaterial;
  headAnchorY: number;
}

export interface WalkMarkerVisualRefs {
  group: THREE.Group;
  outerRing: THREE.Mesh;
  outerRingMat: THREE.MeshBasicMaterial;
  innerRing: THREE.Mesh;
  innerRingMat: THREE.MeshBasicMaterial;
}

export function detectSoftwareGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probeCanvas = document.createElement('canvas');
    const gl2 = probeCanvas.getContext('webgl2');
    if (!gl2) return false;
    const dbg = gl2.getExtension('WEBGL_debug_renderer_info');
    if (!dbg) return false;
    const renderer = String(
      gl2.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || ''
    );
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(renderer);
  } catch {
    return false;
  }
}

export function tagHierarchy(
  root: THREE.Object3D,
  meta: {
    draggableId?: string;
    stationId?: string;
    interactiveKind?: 'sync-core' | 'conference-table';
  }
): void {
  root.traverse((obj) => {
    if (meta.draggableId) {
      obj.userData.draggableId = meta.draggableId;
    }
    if (meta.stationId) {
      obj.userData.stationId = meta.stationId;
    }
    if (meta.interactiveKind) {
      obj.userData.interactiveKind = meta.interactiveKind;
    }
  });
}

function createWoodFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#3c3024';
  ctx.fillRect(0, 0, 512, 512);

  const plankHeight = 64;
  const tones = ['#4a3b2c', '#433528', '#514132', '#3f3225', '#4c3d2e'];

  for (let row = 0; row < 8; row += 1) {
    const y = row * plankHeight;
    const offset = (row % 2) * 128;
    for (let col = -1; col < 3; col += 1) {
      const x = col * 256 + offset;
      ctx.fillStyle = tones[(row * 3 + col + 4) % tones.length];
      ctx.fillRect(x, y, 254, plankHeight - 2);

      // Subtle wood grain lines
      ctx.strokeStyle = 'rgba(20, 14, 9, 0.16)';
      ctx.lineWidth = 1;
      for (let g = 8; g < plankHeight - 6; g += 11) {
        ctx.beginPath();
        ctx.moveTo(x + 4, y + g);
        ctx.lineTo(x + 250, y + g + ((col + row) % 2 === 0 ? 2 : -2));
        ctx.stroke();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(7, 4.5);
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function createServerFloorTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.fillRect(8, 8, 48, 48);
  ctx.fillRect(136, 136, 48, 48);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2.5);
  tex.anisotropy = Math.min(8, maxAnisotropy);
  return tex;
}

function createWhiteboardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 512, 256);

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 4;
  ctx.strokeRect(8, 8, 496, 240);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('TRISTELLAR IT OPS · LIVE MATRIX', 24, 42);

  // Mini bars for Q1-Q4 PM & Branches
  const barColors = ['#0ea5e9', '#10b981', '#f97316', '#8b5cf6'];
  const heights = [110, 88, 132, 74];
  for (let i = 0; i < 4; i += 1) {
    ctx.fillStyle = barColors[i];
    ctx.fillRect(36 + i * 52, 200 - heights[i], 32, heights[i]);
    ctx.fillStyle = '#475569';
    ctx.font = 'bold 13px monospace';
    ctx.fillText(`Q${i + 1}`, 42 + i * 52, 222);
  }

  // Right column checklist lines
  ctx.fillStyle = '#ea580c';
  ctx.font = 'bold 15px monospace';
  ctx.fillText('SYNC TARGETS', 280, 82);
  const items = [
    '• CMMS ASSETS + FLEET',
    '• PM Q1-Q4 AUDITS',
    '• HELPDESK SLA QUEUE',
    '• SPARES & TURNOVERS',
    '• RUIJIE PORTAL LOGS',
  ];
  ctx.fillStyle = '#334155';
  ctx.font = '13px monospace';
  items.forEach((line, idx) => {
    ctx.fillText(line, 280, 110 + idx * 24);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMonitorScreenTexture(
  shortName: string,
  accentHex: string
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 144;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#07101f';
  ctx.fillRect(0, 0, 256, 144);

  // Header bar
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 256, 22);
  ctx.fillStyle = '#04101c';
  ctx.font = 'bold 11px monospace';
  ctx.fillText(shortName.toUpperCase(), 8, 15);

  // Simulated telemetry sparkbars & cards
  ctx.fillStyle = '#111c32';
  ctx.fillRect(10, 32, 112, 46);
  ctx.fillRect(132, 32, 114, 46);
  ctx.fillRect(10, 86, 236, 46);

  ctx.fillStyle = accentHex;
  for (let i = 0; i < 8; i += 1) {
    const h = 10 + ((i * 19) % 30);
    ctx.fillRect(18 + i * 12, 72 - h, 7, h);
  }

  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(142, 42, 78, 6);
  ctx.fillRect(142, 54, 92, 6);
  ctx.fillRect(142, 66, 62, 6);

  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(20, 96, 140, 6);
  ctx.fillStyle = '#64748b';
  ctx.fillRect(20, 108, 200, 5);
  ctx.fillRect(20, 118, 175, 5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function setupStudioLightingAndEnv(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  isSoftwareGl: boolean
): THREE.Texture {
  scene.background = new THREE.Color('#0b1120');
  scene.fog = new THREE.Fog('#0b1120', 42, 85);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.72;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight('#c7d9ff', '#272018', 0.7);
  hemi.position.set(0, 16, 0);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight('#fff2df', 2.3);
  keyLight.position.set(16, 22, 14);
  if (!isSoftwareGl) {
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 4;
    keyLight.shadow.camera.far = 55;
    keyLight.shadow.camera.left = -18;
    keyLight.shadow.camera.right = 18;
    keyLight.shadow.camera.top = 15;
    keyLight.shadow.camera.bottom = -15;
    keyLight.shadow.bias = -0.0005;
  }
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight('#7dd3fc', 0.9);
  rimLight.position.set(-16, 11, -14);
  scene.add(rimLight);

  const corePoint = new THREE.PointLight('#38bdf8', 1.4, 12, 1.5);
  corePoint.position.set(SYNC_CORE_POS.x, 2.2, SYNC_CORE_POS.z);
  scene.add(corePoint);

  return envTex;
}

export function buildOfficeShell(
  renderer: THREE.WebGLRenderer
): { shellGroup: THREE.Group; editGrid: THREE.GridHelper } {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const shell = new THREE.Group();
  shell.name = 'office-shell';

  // Plinth base
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(OFFICE_BOUNDS.floorWidth + 0.8, 0.5, OFFICE_BOUNDS.floorDepth + 0.8),
    new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.85, metalness: 0.15 })
  );
  plinth.position.y = -0.27;
  plinth.receiveShadow = true;
  shell.add(plinth);

  // Main oak wood floor
  const woodTex = createWoodFloorTexture(maxAniso);
  const mainFloor = new THREE.Mesh(
    new THREE.BoxGeometry(OFFICE_BOUNDS.floorWidth, 0.08, OFFICE_BOUNDS.floorDepth),
    new THREE.MeshStandardMaterial({
      map: woodTex,
      roughness: 0.72,
      metalness: 0.05,
    })
  );
  mainFloor.position.y = -0.04;
  mainFloor.receiveShadow = true;
  shell.add(mainFloor);

  // Server room dark anti-static technical tile inset
  const srvW = SERVER_ROOM_ZONE.maxX - SERVER_ROOM_ZONE.minX;
  const srvD = SERVER_ROOM_ZONE.maxZ - SERVER_ROOM_ZONE.minZ;
  const srvTex = createServerFloorTexture(maxAniso);
  const srvFloor = new THREE.Mesh(
    new THREE.BoxGeometry(srvW, 0.03, srvD),
    new THREE.MeshStandardMaterial({
      map: srvTex,
      roughness: 0.42,
      metalness: 0.35,
    })
  );
  srvFloor.position.set(
    (SERVER_ROOM_ZONE.minX + SERVER_ROOM_ZONE.maxX) * 0.5,
    0.015,
    (SERVER_ROOM_ZONE.minZ + SERVER_ROOM_ZONE.maxZ) * 0.5
  );
  srvFloor.receiveShadow = true;
  shell.add(srvFloor);

  // East Ops Lounge Rug
  const loungeRug = new THREE.Mesh(
    new THREE.BoxGeometry(4.8, 0.02, 5.4),
    new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.92, metalness: 0 })
  );
  loungeRug.position.set(10.8, 0.01, 4.8);
  loungeRug.receiveShadow = true;
  shell.add(loungeRug);

  // Architectural Cutaway Walls (North + West walls so camera looks down cleanly)
  const wallMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.75,
    metalness: 0.1,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.5,
    metalness: 0.35,
  });

  // Back North Wall
  const backWall = new THREE.Mesh(
    new THREE.BoxGeometry(OFFICE_BOUNDS.floorWidth + 0.4, 3.4, 0.28),
    wallMat
  );
  backWall.position.set(0, 1.7, -OFFICE_BOUNDS.floorDepth * 0.5 - 0.14);
  backWall.receiveShadow = true;
  backWall.castShadow = true;
  shell.add(backWall);

  const backTrim = new THREE.Mesh(
    new THREE.BoxGeometry(OFFICE_BOUNDS.floorWidth + 0.44, 0.18, 0.32),
    trimMat
  );
  backTrim.position.set(0, 3.42, -OFFICE_BOUNDS.floorDepth * 0.5 - 0.14);
  shell.add(backTrim);

  // Left West Wall
  const leftWall = new THREE.Mesh(
    new THREE.BoxGeometry(0.28, 3.4, OFFICE_BOUNDS.floorDepth + 0.2),
    wallMat
  );
  leftWall.position.set(-OFFICE_BOUNDS.floorWidth * 0.5 - 0.14, 1.7, 0);
  leftWall.receiveShadow = true;
  leftWall.castShadow = true;
  shell.add(leftWall);

  const leftTrim = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.18, OFFICE_BOUNDS.floorDepth + 0.24),
    trimMat
  );
  leftTrim.position.set(-OFFICE_BOUNDS.floorWidth * 0.5 - 0.14, 3.42, 0);
  shell.add(leftTrim);

  // Back Wall Operations Whiteboard
  const wbFrame = new THREE.Mesh(
    new THREE.BoxGeometry(4.4, 2.0, 0.1),
    new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.4, metalness: 0.6 })
  );
  wbFrame.position.set(2.8, 2.0, -OFFICE_BOUNDS.floorDepth * 0.5 + 0.04);
  shell.add(wbFrame);

  const wbBoard = new THREE.Mesh(
    new THREE.PlaneGeometry(4.15, 1.78),
    new THREE.MeshStandardMaterial({
      map: createWhiteboardTexture(),
      roughness: 0.35,
      metalness: 0.05,
    })
  );
  wbBoard.position.set(2.8, 2.0, -OFFICE_BOUNDS.floorDepth * 0.5 + 0.1);
  shell.add(wbBoard);

  // Architectural Windows along back east wall
  const windowGlowMat = new THREE.MeshStandardMaterial({
    color: '#bae6fd',
    emissive: '#38bdf8',
    emissiveIntensity: 0.35,
    roughness: 0.2,
    metalness: 0.1,
  });
  for (let i = 0; i < 2; i += 1) {
    const winFrame = new THREE.Mesh(
      new THREE.BoxGeometry(2.5, 1.85, 0.09),
      trimMat
    );
    winFrame.position.set(7.6 + i * 3.1, 2.05, -OFFICE_BOUNDS.floorDepth * 0.5 + 0.04);
    shell.add(winFrame);

    const pane = new THREE.Mesh(new THREE.PlaneGeometry(2.28, 1.62), windowGlowMat);
    pane.position.set(7.6 + i * 3.1, 2.05, -OFFICE_BOUNDS.floorDepth * 0.5 + 0.1);
    shell.add(pane);
  }

  // Server Room Glass Partition Walls (leaving doorway open at SERVER_ROOM_ZONE.doorCenterZ)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#7dd3fc',
    transparent: true,
    opacity: 0.22,
    roughness: 0.1,
    metalness: 0.1,
  });
  const mullionMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.4,
    metalness: 0.7,
  });

  // South glass wall of server room
  const southLen = SERVER_ROOM_ZONE.maxX - SERVER_ROOM_ZONE.minX;
  const southGlass = new THREE.Mesh(
    new THREE.BoxGeometry(southLen, 2.35, 0.06),
    glassMat
  );
  southGlass.position.set(
    (SERVER_ROOM_ZONE.minX + SERVER_ROOM_ZONE.maxX) * 0.5,
    1.22,
    SERVER_ROOM_ZONE.maxZ
  );
  shell.add(southGlass);

  const southHeader = new THREE.Mesh(
    new THREE.BoxGeometry(southLen, 0.12, 0.12),
    mullionMat
  );
  southHeader.position.set(
    (SERVER_ROOM_ZONE.minX + SERVER_ROOM_ZONE.maxX) * 0.5,
    2.42,
    SERVER_ROOM_ZONE.maxZ
  );
  shell.add(southHeader);

  // East glass partition (split into north & south of doorway)
  const doorNorthStart = SERVER_ROOM_ZONE.minZ;
  const doorNorthEnd = SERVER_ROOM_ZONE.doorCenterZ - SERVER_ROOM_ZONE.doorHalfSpan;
  const northSegLen = Math.max(0.4, doorNorthEnd - doorNorthStart);
  const eastNorthGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 2.35, northSegLen),
    glassMat
  );
  eastNorthGlass.position.set(
    SERVER_ROOM_ZONE.maxX,
    1.22,
    (doorNorthStart + doorNorthEnd) * 0.5
  );
  shell.add(eastNorthGlass);

  const doorSouthStart = SERVER_ROOM_ZONE.doorCenterZ + SERVER_ROOM_ZONE.doorHalfSpan;
  const doorSouthEnd = SERVER_ROOM_ZONE.maxZ;
  const southSegLen = Math.max(0.4, doorSouthEnd - doorSouthStart);
  const eastSouthGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 2.35, southSegLen),
    glassMat
  );
  eastSouthGlass.position.set(
    SERVER_ROOM_ZONE.maxX,
    1.22,
    (doorSouthStart + doorSouthEnd) * 0.5
  );
  shell.add(eastSouthGlass);

  const eastHeader = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.14, SERVER_ROOM_ZONE.maxZ - SERVER_ROOM_ZONE.minZ),
    mullionMat
  );
  eastHeader.position.set(
    SERVER_ROOM_ZONE.maxX,
    2.42,
    (SERVER_ROOM_ZONE.minZ + SERVER_ROOM_ZONE.maxZ) * 0.5
  );
  shell.add(eastHeader);

  // Glowing cyan doorway threshold strip
  const doorStrip = new THREE.Mesh(
    new THREE.BoxGeometry(0.24, 0.025, SERVER_ROOM_ZONE.doorHalfSpan * 2),
    new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.9,
      roughness: 0.3,
    })
  );
  doorStrip.position.set(SERVER_ROOM_ZONE.maxX, 0.02, SERVER_ROOM_ZONE.doorCenterZ);
  shell.add(doorStrip);

  // Edit Layout floor snap grid (hidden unless Edit Layout mode is active)
  const editGrid = new THREE.GridHelper(26, 52, '#38bdf8', '#1e293b');
  editGrid.position.y = 0.035;
  editGrid.visible = false;
  shell.add(editGrid);

  return { shellGroup: shell, editGrid };
}

function buildStationProp(propType: DeskPropType, accentHex: string): THREE.Group {
  const g = new THREE.Group();
  const darkMetal = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.35,
    metalness: 0.7,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.45,
    roughness: 0.3,
    metalness: 0.4,
  });

  if (propType === 'server-mini') {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.44, 0.36), darkMetal);
    tower.position.y = 0.22;
    g.add(tower);
    const led = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.04, 0.03), accentMat);
    led.position.set(0, 0.34, 0.18);
    g.add(led);
  } else if (propType === 'pm-scanner') {
    const clipboard = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.03, 0.42),
      new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.6 })
    );
    clipboard.position.y = 0.02;
    g.add(clipboard);
    const scanner = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.18), accentMat);
    scanner.position.set(0.08, 0.09, 0);
    g.add(scanner);
  } else if (propType === 'ticket-phones') {
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.34, 12), darkMetal);
    stand.position.y = 0.17;
    g.add(stand);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.025, 8, 16, Math.PI), accentMat);
    band.position.y = 0.32;
    g.add(band);
  } else if (propType === 'parts-bin') {
    const bin = new THREE.Mesh(
      new THREE.BoxGeometry(0.38, 0.2, 0.28),
      new THREE.MeshStandardMaterial({ color: '#b45309', roughness: 0.6 })
    );
    bin.position.y = 0.1;
    g.add(bin);
    const label = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.08, 0.02), accentMat);
    label.position.set(0, 0.11, 0.145);
    g.add(label);
  } else if (propType === 'wifi-router') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.07, 0.22), darkMetal);
    body.position.y = 0.035;
    g.add(body);
    for (const ax of [-0.12, 0.12]) {
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.3, 8), darkMetal);
      ant.position.set(ax, 0.18, -0.07);
      g.add(ant);
    }
    const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 10), accentMat);
    pulse.position.set(0, 0.08, 0.07);
    g.add(pulse);
  } else {
    const radio = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.18, 0.22), darkMetal);
    radio.position.y = 0.09;
    g.add(radio);
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.32, 8), accentMat);
    ant.position.set(0.09, 0.24, -0.05);
    g.add(ant);
  }

  return g;
}

export function buildDeskGroup(agent: OfficeAgentConfig): DeskVisualRefs {
  const group = new THREE.Group();
  group.name = agent.draggableId;

  const legMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.38,
    metalness: 0.72,
  });
  const topMat = new THREE.MeshStandardMaterial({
    color: '#c29b6d',
    roughness: 0.58,
    metalness: 0.06,
  });
  const plasticMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.48,
    metalness: 0.3,
  });

  // Selection ring on floor
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(1.45, 1.62, 40),
    new THREE.MeshBasicMaterial({
      color: agent.accentHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
    })
  );
  selectionRing.rotation.x = -Math.PI * 0.5;
  selectionRing.position.y = 0.03;
  group.add(selectionRing);

  // Desk Tabletop
  const deskTop = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.1, 1.25), topMat);
  deskTop.position.y = 0.78;
  deskTop.castShadow = true;
  deskTop.receiveShadow = true;
  group.add(deskTop);

  // 4 Steel Legs
  for (const lx of [-1.1, 1.1]) {
    for (const lz of [-0.48, 0.48]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.74, 0.09), legMat);
      leg.position.set(lx, 0.37, lz);
      leg.castShadow = true;
      group.add(leg);
    }
  }

  // Dual Monitor Setup
  const monitorStand = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.04, 0.22), legMat);
  monitorStand.position.set(-0.2, 0.85, -0.32);
  group.add(monitorStand);

  const neck = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.32, 0.08), legMat);
  neck.position.set(-0.2, 0.99, -0.35);
  group.add(neck);

  const bezel = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.62, 0.05), plasticMat);
  bezel.position.set(-0.2, 1.24, -0.32);
  bezel.castShadow = true;
  group.add(bezel);

  const screenTex = createMonitorScreenTexture(agent.shortName, agent.accentHex);
  const screenMat = new THREE.MeshStandardMaterial({
    map: screenTex,
    emissive: '#ffffff',
    emissiveMap: screenTex,
    emissiveIntensity: 0.72,
    roughness: 0.2,
    metalness: 0.05,
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.54), screenMat);
  screen.position.set(-0.2, 1.24, -0.292);
  group.add(screen);

  // Keyboard & Mouse
  const keyboard = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.025, 0.22), plasticMat);
  keyboard.position.set(-0.2, 0.845, 0.14);
  group.add(keyboard);

  const mouse = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.025, 0.12), plasticMat);
  mouse.position.set(0.24, 0.845, 0.14);
  group.add(mouse);

  // Ceramic Coffee Mug
  const mug = new THREE.Mesh(
    new THREE.CylinderGeometry(0.055, 0.05, 0.11, 12),
    new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.3 })
  );
  mug.position.set(0.55, 0.885, 0.22);
  group.add(mug);

  // Station-specific desk prop
  const prop = buildStationProp(agent.propType, agent.accentHex);
  prop.position.set(0.76, 0.83, -0.2);
  group.add(prop);

  // Live Status LED Beacon Strip on front edge of desk
  const statusLedMat = new THREE.MeshStandardMaterial({
    color: '#10b981',
    emissive: '#10b981',
    emissiveIntensity: 0.85,
    roughness: 0.25,
  });
  const statusLed = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.06, 0.05), statusLedMat);
  statusLed.position.set(0.85, 0.79, 0.62);
  group.add(statusLed);

  // Ergonomic Swivel Chair (placed cleanly at seatOffset relative to desk)
  const chairGroup = new THREE.Group();
  chairGroup.position.set(agent.seatOffset.dx, 0, agent.seatOffset.dz);

  const baseStar = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.06, 6), legMat);
  baseStar.position.y = 0.06;
  chairGroup.add(baseStar);

  const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.38, 10), legMat);
  piston.position.y = 0.26;
  chairGroup.add(piston);

  const seatMat = new THREE.MeshStandardMaterial({
    color: '#27272a',
    roughness: 0.65,
    metalness: 0.1,
  });
  const seatCushion = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.09, 0.56), seatMat);
  seatCushion.position.y = 0.46;
  seatCushion.castShadow = true;
  chairGroup.add(seatCushion);

  const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.62, 0.09), seatMat);
  backrest.position.set(0, 0.82, 0.25);
  backrest.castShadow = true;
  chairGroup.add(backrest);

  group.add(chairGroup);

  // Edit-mode bounding outline box
  const boxGeo = new THREE.BoxGeometry(2.85, 1.5, 2.5);
  const edges = new THREE.EdgesGeometry(boxGeo);
  boxGeo.dispose();
  const editOutline = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: '#38bdf8' })
  );
  editOutline.position.set(0, 0.78, 0.4);
  editOutline.visible = false;
  group.add(editOutline);

  tagHierarchy(group, { draggableId: agent.draggableId, stationId: agent.id });

  return {
    group,
    chairGroup,
    selectionRing,
    statusLed,
    statusLedMat,
    screenMat,
    editOutline,
  };
}

export function updateDeskStatusVisuals(
  refs: DeskVisualRefs,
  status: StationLiveStatus,
  isSelected: boolean,
  editLayoutMode: boolean,
  elapsed: number
): void {
  let colorHex = '#10b981';
  let intensity = 0.75;
  if (status === 'Needs Triage') {
    colorHex = '#f43f5e';
    intensity = 1.0 + 0.45 * Math.sin(elapsed * 5.0);
  } else if (status === 'New Deltas') {
    colorHex = '#f97316';
    intensity = 0.85 + 0.25 * Math.sin(elapsed * 3.2);
  }
  refs.statusLedMat.color.set(colorHex);
  refs.statusLedMat.emissive.set(colorHex);
  refs.statusLedMat.emissiveIntensity = intensity;

  const ringMat = refs.selectionRing.material as THREE.MeshBasicMaterial;
  ringMat.opacity = isSelected ? 0.85 : 0;
  refs.editOutline.visible = editLayoutMode;
}

export function buildSyncCoreGroup(): SyncCoreVisualRefs {
  const group = new THREE.Group();
  group.name = 'sync-core-cluster';

  const rackMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.35,
    metalness: 0.7,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.4,
    metalness: 0.75,
  });

  // Pedestal base
  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(1.15, 1.32, 0.36, 8),
    rackMat
  );
  pedestal.position.y = 0.18;
  pedestal.castShadow = true;
  pedestal.receiveShadow = true;
  group.add(pedestal);

  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.88, 0.96, 0.18, 8),
    trimMat
  );
  collar.position.y = 0.45;
  group.add(collar);

  // Rotating ring
  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.76, 0.04, 10, 28),
    new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0ea5e9',
      emissiveIntensity: 0.9,
      roughness: 0.2,
      metalness: 0.6,
    })
  );
  innerRing.position.y = 1.45;
  group.add(innerRing);

  // Floating Octahedron Crystal Core
  const crystalMat = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#0284c7',
    emissiveIntensity: 1.25,
    roughness: 0.12,
    metalness: 0.35,
  });
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.52, 0), crystalMat);
  crystal.position.y = 1.55;
  crystal.castShadow = true;
  group.add(crystal);

  // Floor pulse halo
  const haloMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.45,
  });
  const outerHalo = new THREE.Mesh(new THREE.RingGeometry(1.38, 1.55, 36), haloMat);
  outerHalo.rotation.x = -Math.PI * 0.5;
  outerHalo.position.y = 0.04;
  group.add(outerHalo);

  // Top beacon sphere
  const beaconMat = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#38bdf8',
    emissiveIntensity: 1.0,
    roughness: 0.2,
  });

  // Two Server Racks flanking back of Server Room
  const rackLeds: THREE.MeshStandardMaterial[] = [];
  const rackOffsets = [
    { x: -2.5, z: -1.6 },
    { x: -2.5, z: 1.2 },
  ];

  rackOffsets.forEach((off) => {
    const rack = new THREE.Group();
    rack.position.set(off.x, 0, off.z);

    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.15, 2.35, 1.05), rackMat);
    cabinet.position.y = 1.18;
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    rack.add(cabinet);

    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.15, 0.92), trimMat);
    bezel.position.set(0.56, 1.18, 0);
    rack.add(bezel);

    for (let slot = 0; slot < 5; slot += 1) {
      const ledMat = new THREE.MeshStandardMaterial({
        color: slot % 2 === 0 ? '#34d399' : '#38bdf8',
        emissive: slot % 2 === 0 ? '#10b981' : '#0284c7',
        emissiveIntensity: 0.9,
      });
      rackLeds.push(ledMat);
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.58), ledMat);
      led.position.set(0.59, 0.55 + slot * 0.34, 0);
      rack.add(led);
    }

    group.add(rack);
  });

  group.position.set(SYNC_CORE_POS.x, 0, SYNC_CORE_POS.z);
  tagHierarchy(group, { interactiveKind: 'sync-core' });

  return {
    group,
    crystal,
    crystalMat,
    innerRing,
    outerHalo,
    haloMat,
    beaconMat,
    rackLeds,
  };
}

export function buildWalkMarkerGroup(): WalkMarkerVisualRefs {
  const group = new THREE.Group();
  group.name = 'agent-walk-marker';
  group.visible = false;

  const outerRingMat = new THREE.MeshBasicMaterial({
    color: '#fb923c',
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85,
  });
  const outerRing = new THREE.Mesh(
    new THREE.RingGeometry(0.36, 0.46, 28),
    outerRingMat
  );
  outerRing.rotation.x = -Math.PI * 0.5;
  outerRing.position.y = 0.04;
  group.add(outerRing);

  const innerRingMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.9,
  });
  const innerRing = new THREE.Mesh(
    new THREE.RingGeometry(0.14, 0.22, 20),
    innerRingMat
  );
  innerRing.rotation.x = -Math.PI * 0.5;
  innerRing.position.y = 0.045;
  group.add(innerRing);

  return { group, outerRing, outerRingMat, innerRing, innerRingMat };
}

export function updateWalkMarkerVisuals(
  refs: WalkMarkerVisualRefs,
  elapsed: number,
  active: boolean
): void {
  refs.group.visible = active;
  if (!active) return;
  const pulse = 1 + Math.sin(elapsed * 7) * 0.14;
  refs.outerRing.scale.set(pulse, pulse, 1);
  refs.innerRing.scale.set(1.15 - Math.sin(elapsed * 7) * 0.1, 1.15 - Math.sin(elapsed * 7) * 0.1, 1);
  refs.outerRingMat.opacity = 0.65 + Math.sin(elapsed * 7) * 0.22;
}

export function updateSyncCoreVisuals(
  refs: SyncCoreVisualRefs,
  elapsed: number,
  syncing: boolean,
  hasTriage: boolean
): void {
  const speed = syncing ? 2.4 : 0.95;
  refs.crystal.rotation.y = elapsed * speed;
  refs.crystal.position.y = 1.52 + Math.sin(elapsed * 2.2) * 0.12;
  refs.innerRing.rotation.x = Math.PI * 0.35 + Math.sin(elapsed * 1.1) * 0.25;
  refs.innerRing.rotation.y = -elapsed * (speed * 0.8);

  const activeHex = syncing ? '#fb923c' : hasTriage ? '#f43f5e' : '#38bdf8';
  refs.crystalMat.color.set(activeHex);
  refs.crystalMat.emissive.set(activeHex);
  refs.crystalMat.emissiveIntensity = syncing ? 1.55 + Math.sin(elapsed * 6) * 0.35 : 1.15;
  refs.haloMat.color.set(activeHex);
  refs.haloMat.opacity = syncing ? 0.7 : 0.35 + Math.sin(elapsed * 2) * 0.1;

  for (let i = 0; i < refs.rackLeds.length; i += 1) {
    const mat = refs.rackLeds[i];
    const pulse = Math.sin(elapsed * (syncing ? 8 : 3) + i * 1.7) > 0 ? 1.25 : 0.25;
    mat.emissiveIntensity = pulse;
  }
}

export function buildOfficePropGroup(
  prop: OfficePropConfig
): { group: THREE.Group; editOutline: THREE.LineSegments } {
  const group = new THREE.Group();
  group.name = prop.id;

  const darkMetal = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.4,
    metalness: 0.7,
  });
  const walnutMat = new THREE.MeshStandardMaterial({
    color: '#5c4028',
    roughness: 0.52,
    metalness: 0.08,
  });
  const slateMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.72,
    metalness: 0.12,
  });

  let outlineSize: [number, number, number] = [1.2, 1.2, 1.2];
  let outlineY = 0.6;

  if (prop.kind === 'conference-table') {
    outlineSize = [4.6, 1.3, 3.8];
    outlineY = 0.68;

    const rug = new THREE.Mesh(
      new THREE.CylinderGeometry(2.7, 2.7, 0.02, 32),
      new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.94 })
    );
    rug.position.y = 0.01;
    rug.receiveShadow = true;
    group.add(rug);

    const tableTop = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.75, 0.11, 24), walnutMat);
    tableTop.scale.set(1.25, 1, 0.92);
    tableTop.position.y = 0.76;
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    group.add(tableTop);

    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.48, 0.72, 12), darkMetal);
    ped.position.y = 0.36;
    ped.castShadow = true;
    group.add(ped);

    // Center holographic briefing puck
    const puck = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.32, 0.06, 16),
      new THREE.MeshStandardMaterial({
        color: '#38bdf8',
        emissive: '#0284c7',
        emissiveIntensity: 0.85,
        roughness: 0.25,
      })
    );
    puck.position.y = 0.84;
    group.add(puck);

    // 6 Conference chairs arranged around table
    const seatCoords = [
      [-1.35, -1.25],
      [0, -1.52],
      [1.35, -1.25],
      [-1.35, 1.25],
      [0, 1.52],
      [1.35, 1.25],
    ];
    seatCoords.forEach(([cx, cz]) => {
      const chair = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.24, 0.46, 12), slateMat);
      chair.position.set(cx, 0.23, cz);
      chair.castShadow = true;
      group.add(chair);
    });
  } else if (prop.kind === 'lounge-sofa') {
    outlineSize = [1.4, 1.1, 2.8];
    outlineY = 0.55;
    const fabricMat = new THREE.MeshStandardMaterial({
      color: '#0f766e',
      roughness: 0.86,
      metalness: 0.02,
    });
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.38, 2.45), fabricMat);
    base.position.y = 0.24;
    base.castShadow = true;
    group.add(base);

    const back = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.55, 2.45), fabricMat);
    back.position.set(0.41, 0.62, 0);
    back.castShadow = true;
    group.add(back);

    for (const armZ of [-1.12, 1.12]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.46, 0.2), fabricMat);
      arm.position.set(0, 0.42, armZ);
      arm.castShadow = true;
      group.add(arm);
    }
  } else if (prop.kind === 'coffee-table') {
    outlineSize = [1.5, 0.8, 1.1];
    outlineY = 0.4;
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.08, 0.85), walnutMat);
    top.position.y = 0.42;
    top.castShadow = true;
    group.add(top);

    for (const lx of [-0.5, 0.5]) {
      for (const lz of [-0.32, 0.32]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 0.38, 8), darkMetal);
        leg.position.set(lx, 0.19, lz);
        group.add(leg);
      }
    }

    const laptop = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.25), darkMetal);
    laptop.position.set(-0.12, 0.48, 0.05);
    group.add(laptop);
  } else if (prop.kind === 'water-cooler') {
    outlineSize = [0.9, 1.7, 0.9];
    outlineY = 0.85;
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 1.0, 0.55),
      new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.4 })
    );
    body.position.y = 0.5;
    body.castShadow = true;
    group.add(body);

    const jug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.21, 0.21, 0.56, 14),
      new THREE.MeshPhysicalMaterial({
        color: '#7dd3fc',
        transparent: true,
        opacity: 0.65,
        roughness: 0.15,
      })
    );
    jug.position.y = 1.28;
    group.add(jug);
  } else if (prop.kind === 'filing-cabinet') {
    outlineSize = [1.5, 1.45, 0.9];
    outlineY = 0.72;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.25, 1.28, 0.68), darkMetal);
    cab.position.y = 0.64;
    cab.castShadow = true;
    group.add(cab);
    for (let i = 0; i < 3; i += 1) {
      const handle = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.04, 0.04),
        new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.8, roughness: 0.25 })
      );
      handle.position.set(0, 0.34 + i * 0.36, 0.35);
      group.add(handle);
    }
  } else {
    // Potted plant (variants)
    outlineSize = [1.05, 1.5, 1.05];
    outlineY = 0.75;
    const potColor =
      prop.variant === 1 ? '#b45309' : prop.variant === 2 ? '#334155' : '#d6d3d1';
    const pot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.24, 0.52, 12),
      new THREE.MeshStandardMaterial({ color: potColor, roughness: 0.72 })
    );
    pot.position.y = 0.26;
    pot.castShadow = true;
    group.add(pot);

    const leafMat = new THREE.MeshStandardMaterial({
      color: prop.variant === 2 ? '#15803d' : '#16a34a',
      roughness: 0.68,
    });
    const bush1 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.36, 0), leafMat);
    bush1.position.set(0, 0.76, 0);
    bush1.castShadow = true;
    group.add(bush1);
    const bush2 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), leafMat);
    bush2.position.set(0.18, 0.98, 0.06);
    bush2.castShadow = true;
    group.add(bush2);
    const bush3 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.26, 0), leafMat);
    bush3.position.set(-0.16, 0.94, -0.08);
    bush3.castShadow = true;
    group.add(bush3);
  }

  const bGeo = new THREE.BoxGeometry(outlineSize[0], outlineSize[1], outlineSize[2]);
  const edges = new THREE.EdgesGeometry(bGeo);
  bGeo.dispose();
  const editOutline = new THREE.LineSegments(
    edges,
    new THREE.LineBasicMaterial({ color: '#38bdf8' })
  );
  editOutline.position.y = outlineY;
  editOutline.visible = false;
  group.add(editOutline);

  tagHierarchy(group, {
    draggableId: prop.id,
    interactiveKind:
      prop.kind === 'conference-table' ? 'conference-table' : undefined,
  });

  return { group, editOutline };
}

export function buildAgentRig(agent: OfficeAgentConfig): AgentRigRefs {
  const root = new THREE.Group();
  root.name = `agent-rig-${agent.id}`;

  // Contact shadow disc
  const shadowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(0.42, 20),
    new THREE.MeshBasicMaterial({
      color: '#020617',
      transparent: true,
      opacity: 0.42,
    })
  );
  shadowDisc.rotation.x = -Math.PI * 0.5;
  shadowDisc.position.y = 0.032;
  root.add(shadowDisc);

  // Status ring at feet
  const statusRingMat = new THREE.MeshBasicMaterial({
    color: agent.accentHex,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.72,
  });
  const statusRing = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.56, 28),
    statusRingMat
  );
  statusRing.rotation.x = -Math.PI * 0.5;
  statusRing.position.y = 0.036;
  root.add(statusRing);

  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const hips = new THREE.Group();
  hips.position.y = 0.64;
  bodyPivot.add(hips);

  const pantsMat = new THREE.MeshStandardMaterial({
    color: agent.pantsHex,
    roughness: 0.78,
  });
  const shoeMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.5,
  });
  const shirtMat = new THREE.MeshStandardMaterial({
    color: agent.shirtHex,
    roughness: 0.62,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: agent.skinHex,
    roughness: 0.58,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: agent.hairHex,
    roughness: 0.74,
  });

  // Left & Right Legs pivoted at hip
  const makeLeg = (xOff: number) => {
    const leg = new THREE.Group();
    leg.position.set(xOff, 0, 0);
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.54, 0.17), pantsMat);
    thigh.position.y = -0.27;
    thigh.castShadow = true;
    leg.add(thigh);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.1, 0.24), shoeMat);
    shoe.position.set(0, -0.58, 0.03);
    shoe.castShadow = true;
    leg.add(shoe);
    return leg;
  };

  const leftLeg = makeLeg(-0.11);
  const rightLeg = makeLeg(0.11);
  hips.add(leftLeg);
  hips.add(rightLeg);

  // Torso
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.54, 0.26), shirtMat);
  torso.position.y = 0.27;
  torso.castShadow = true;
  hips.add(torso);

  // Chest ID badge
  const badge = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.14, 0.03),
    new THREE.MeshStandardMaterial({
      color: agent.accentHex,
      emissive: agent.accentHex,
      emissiveIntensity: 0.35,
    })
  );
  badge.position.set(0.11, 0.32, 0.14);
  hips.add(badge);

  // Left & Right Arms pivoted at shoulder
  const makeArm = (xOff: number) => {
    const arm = new THREE.Group();
    arm.position.set(xOff, 0.48, 0);
    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.4, 0.14), shirtMat);
    sleeve.position.y = -0.2;
    sleeve.castShadow = true;
    arm.add(sleeve);
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), skinMat);
    hand.position.y = -0.44;
    arm.add(hand);
    return arm;
  };

  const leftArm = makeArm(-0.29);
  const rightArm = makeArm(0.29);
  hips.add(leftArm);
  hips.add(rightArm);

  // Head Group
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.62, 0);
  hips.add(headGroup);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.35, 0.34), skinMat);
  head.position.y = 0.18;
  head.castShadow = true;
  headGroup.add(head);

  // Hair cap
  const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.13, 0.37), hairMat);
  hairTop.position.set(0, 0.35, -0.01);
  headGroup.add(hairTop);

  const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.1), hairMat);
  hairBack.position.set(0, 0.21, -0.15);
  headGroup.add(hairBack);

  // Eyes
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#0f172a' });
  for (const ex of [-0.08, 0.08]) {
    const eye = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.05, 0.02), eyeMat);
    eye.position.set(ex, 0.19, 0.175);
    headGroup.add(eye);
  }

  // Role Accessory
  if (agent.accessory === 'headset') {
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.21, 0.025, 8, 16, Math.PI),
      new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.3 })
    );
    band.position.y = 0.26;
    band.rotation.y = Math.PI * 0.5;
    headGroup.add(band);
    const mic = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.03, 0.18),
      new THREE.MeshStandardMaterial({ color: agent.accentHex, emissive: agent.accentHex, emissiveIntensity: 0.4 })
    );
    mic.position.set(0.2, 0.1, 0.12);
    headGroup.add(mic);
  } else if (agent.accessory === 'glasses' || agent.accessory === 'visor') {
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.07, 0.04),
      new THREE.MeshStandardMaterial({
        color: agent.accessory === 'visor' ? agent.accentHex : '#0f172a',
        emissive: agent.accessory === 'visor' ? agent.accentHex : '#000000',
        emissiveIntensity: agent.accessory === 'visor' ? 0.5 : 0,
      })
    );
    frame.position.set(0, 0.2, 0.18);
    headGroup.add(frame);
  } else if (agent.accessory === 'cap') {
    const capDome = new THREE.Mesh(
      new THREE.BoxGeometry(0.39, 0.12, 0.38),
      new THREE.MeshStandardMaterial({ color: agent.shirtHex, roughness: 0.6 })
    );
    capDome.position.set(0, 0.37, 0);
    headGroup.add(capDome);
    const brim = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.04, 0.18),
      new THREE.MeshStandardMaterial({ color: agent.shirtHex, roughness: 0.6 })
    );
    brim.position.set(0, 0.31, 0.23);
    headGroup.add(brim);
  }

  tagHierarchy(root, { stationId: agent.id });

  return {
    root,
    bodyPivot,
    hips,
    torso,
    headGroup,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    statusRing,
    statusRingMat,
    headAnchorY: 2.05,
  };
}

export function animateAgentRig(
  rig: AgentRigRefs,
  opts: {
    moving: boolean;
    activity: OfficeActivity;
    status: StationLiveStatus;
    isSelected: boolean;
    isHovered?: boolean;
    isWaving?: boolean;
    isChatting?: boolean;
    elapsed: number;
    phaseOffset: number;
  }
): void {
  const {
    moving,
    activity,
    status,
    isSelected,
    isHovered = false,
    isWaving = false,
    isChatting = false,
    elapsed,
    phaseOffset,
  } = opts;
  const t = elapsed + phaseOffset;

  // Status ring color + prominence
  if (status === 'Needs Triage') {
    rig.statusRingMat.color.set('#f43f5e');
    rig.statusRingMat.opacity = 0.8 + Math.sin(elapsed * 5) * 0.15;
  } else if (status === 'New Deltas') {
    rig.statusRingMat.color.set('#fb923c');
    rig.statusRingMat.opacity = isHovered ? 0.92 : 0.72;
  } else {
    rig.statusRingMat.color.set(
      isHovered ? '#fb923c' : isSelected ? '#38bdf8' : '#10b981'
    );
    rig.statusRingMat.opacity = isHovered ? 0.96 : isSelected ? 0.9 : 0.45;
  }

  const ringScale = isHovered ? 1.26 : isSelected ? 1.18 : 1.0;
  rig.statusRing.scale.set(ringScale, ringScale, 1);

  if (moving) {
    // Crisp walking stride
    const stride = Math.sin(elapsed * 9.5 + phaseOffset);
    rig.hips.position.y = 0.64 + Math.abs(Math.cos(elapsed * 9.5 + phaseOffset)) * 0.05;
    rig.leftLeg.rotation.x = stride * 0.65;
    rig.rightLeg.rotation.x = -stride * 0.65;
    rig.leftArm.rotation.x = -stride * 0.55;
    rig.leftArm.rotation.z = 0;
    rig.rightArm.rotation.x = isWaving ? -2.45 : stride * 0.55;
    rig.rightArm.rotation.z = isWaving ? 0.45 + Math.sin(elapsed * 12) * 0.35 : 0;
    rig.headGroup.rotation.y = Math.sin(t * 1.8) * 0.12;
    rig.headGroup.rotation.x = 0;
    rig.torso.rotation.x = 0.06;
    return;
  }

  // Cheerful greeting wave reaction when clicked or waved at
  if (isWaving) {
    rig.hips.position.y = 0.64 + Math.abs(Math.sin(elapsed * 6.5)) * 0.04;
    rig.leftLeg.rotation.x = 0;
    rig.rightLeg.rotation.x = 0;
    rig.leftArm.rotation.x = -0.18;
    rig.leftArm.rotation.z = -0.08;
    rig.rightArm.rotation.x = -2.55;
    rig.rightArm.rotation.z = 0.42 + Math.sin(elapsed * 12.5) * 0.42;
    rig.headGroup.rotation.x = -0.08 + Math.sin(elapsed * 6.5) * 0.06;
    rig.headGroup.rotation.y = Math.sin(elapsed * 3.5) * 0.16;
    rig.torso.rotation.x = -0.03;
    return;
  }

  // Attentive conversational animation while Speech Bubble Chat is open
  if (isChatting || activity === 'Chatting') {
    rig.hips.position.y = 0.64 + Math.sin(t * 2.4) * 0.02;
    rig.leftLeg.rotation.x = 0;
    rig.rightLeg.rotation.x = 0;
    rig.leftArm.rotation.x = -0.45 + Math.sin(t * 3.1) * 0.18;
    rig.leftArm.rotation.z = -0.08;
    rig.rightArm.rotation.x = -0.62 + Math.cos(t * 3.6) * 0.24;
    rig.rightArm.rotation.z = 0.12 + Math.sin(t * 2.4) * 0.08;
    rig.headGroup.rotation.x = Math.sin(t * 2.2) * 0.08;
    rig.headGroup.rotation.y = Math.sin(t * 1.3) * 0.14;
    rig.torso.rotation.x = 0.02;
    return;
  }

  rig.leftArm.rotation.z = 0;
  rig.rightArm.rotation.z = 0;

  if (activity === 'Typing' || activity === 'Working') {
    // Seated at desk chair
    rig.hips.position.y = 0.48;
    rig.leftLeg.rotation.x = -1.22;
    rig.rightLeg.rotation.x = -1.22;
    const typeSpeed = activity === 'Typing' ? 14 : 6;
    rig.leftArm.rotation.x = -0.95 + Math.sin(t * typeSpeed) * 0.18;
    rig.rightArm.rotation.x = -0.95 + Math.cos(t * typeSpeed) * 0.18;
    rig.headGroup.rotation.x = (isHovered ? -0.05 : 0.12) + Math.sin(t * 1.6) * 0.04;
    rig.headGroup.rotation.y = Math.sin(t * 0.9) * 0.12;
    rig.torso.rotation.x = 0.08;
    return;
  }

  if (activity === 'Checking Core') {
    rig.hips.position.y = 0.64 + Math.sin(t * 2.2) * 0.02;
    rig.leftLeg.rotation.x = 0;
    rig.rightLeg.rotation.x = 0;
    rig.leftArm.rotation.x = -0.35 + Math.sin(t * 3.1) * 0.12;
    rig.rightArm.rotation.x = -0.95 + Math.sin(t * 4.4) * 0.16;
    rig.headGroup.rotation.x = -0.14;
    rig.headGroup.rotation.y = Math.sin(t * 2.1) * 0.25;
    rig.torso.rotation.x = 0;
    return;
  }

  if (activity === 'Stand-Up') {
    rig.hips.position.y = 0.64 + Math.sin(t * 2.0) * 0.018;
    rig.leftLeg.rotation.x = 0;
    rig.rightLeg.rotation.x = 0;
    rig.leftArm.rotation.x = -0.25 + Math.sin(t * 3.2) * 0.18;
    rig.rightArm.rotation.x = -0.4 + Math.cos(t * 3.5) * 0.22;
    rig.headGroup.rotation.x = Math.sin(t * 2.8) * 0.08;
    rig.headGroup.rotation.y = Math.sin(t * 1.4) * 0.26;
    rig.torso.rotation.x = 0.03;
    return;
  }

  if (activity === 'Triage') {
    // Urgent alert posture
    rig.hips.position.y = 0.64 + Math.abs(Math.sin(t * 5.2)) * 0.08;
    rig.leftLeg.rotation.x = 0;
    rig.rightLeg.rotation.x = 0;
    rig.leftArm.rotation.x = -1.6 + Math.sin(t * 7.5) * 0.35;
    rig.rightArm.rotation.x = -1.6 - Math.sin(t * 7.5) * 0.35;
    rig.headGroup.rotation.x = -0.08;
    rig.headGroup.rotation.y = Math.sin(t * 4.2) * 0.3;
    rig.torso.rotation.x = 0;
    return;
  }

  // Idle / At Spot standing/breathing
  rig.hips.position.y = 0.64 + Math.sin(t * 1.8) * 0.015;
  rig.leftLeg.rotation.x = 0;
  rig.rightLeg.rotation.x = 0;
  rig.leftArm.rotation.x = Math.sin(t * 1.5) * 0.06;
  rig.rightArm.rotation.x = -Math.sin(t * 1.5) * 0.06;
  rig.headGroup.rotation.x = isHovered ? -0.06 : 0;
  rig.headGroup.rotation.y = Math.sin(t * 0.8) * 0.18;
  rig.torso.rotation.x = 0;
}

export function disposeSceneResources(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  envTex?: THREE.Texture | null
): void {
  const textures = new Set<THREE.Texture>();
  if (envTex) textures.add(envTex);

  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
      ? [mesh.material]
      : [];
    for (const mat of mats) {
      if (!mat) continue;
      const anyMat = mat as unknown as Record<string, unknown>;
      for (const val of Object.values(anyMat)) {
        if (val && typeof val === 'object' && (val as THREE.Texture).isTexture) {
          textures.add(val as THREE.Texture);
        }
      }
      mat.dispose();
    }
  });

  textures.forEach((tex) => tex.dispose());
  renderer.dispose();
}
