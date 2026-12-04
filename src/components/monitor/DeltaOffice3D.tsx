import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  AlertTriangle,
  Bot,
  Camera,
  ChevronDown,
  ChevronUp,
  Eye,
  Hand,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  Move,
  RefreshCw,
  RotateCcw,
  Server,
  Users,
} from 'lucide-react';
import type {
  ActiveModule,
  AgentChatId,
  CmmsDelta,
  DeltaStatus,
  MonitorState,
  MonitorStationSnapshot,
  StationLiveStatus,
} from '../../types/cmms';
import { buildStationSnapshots } from '../../services/deltaMonitor';
import {
  AgentChatDrawer,
  type DrawerOpenMode,
  type DrawerPresentation,
} from './AgentChatDrawer';
import {
  buildWalkPath3D,
  clampAndSnapOfficePos,
  getAgentCorePos,
  getAgentSeatPos,
  getAgentStandupPos,
  loadOfficeLayout,
  OFFICE_AGENTS,
  OFFICE_BOUNDS,
  OFFICE_PROPS,
  resetOfficeLayout,
  saveOfficeLayout,
  SERVER_ROOM_ZONE,
  SYNC_CORE_POS,
  type OfficeActivity,
  type OfficeLayoutMap,
  type Vec2Pos,
} from './office3dConfig';
import {
  animateAgentRig,
  buildAgentRig,
  buildDeskGroup,
  buildOfficePropGroup,
  buildOfficeShell,
  buildSyncCoreGroup,
  buildWalkMarkerGroup,
  detectSoftwareGl,
  disposeSceneResources,
  setupStudioLightingAndEnv,
  updateDeskStatusVisuals,
  updateSyncCoreVisuals,
  updateWalkMarkerVisuals,
  type AgentRigRefs,
  type DeskVisualRefs,
} from './office3dScene';

export interface DeltaOffice3DProps {
  deltas: CmmsDelta[];
  monitorState: MonitorState | null;
  selectedStationId?: string | null;
  deltaSyncing?: boolean;
  compact?: boolean;
  fullViewport?: boolean;
  operatorName?: string;
  onSelectStation: (stationId: string) => void;
  onTriggerSync?: () => void;
  onUpdateDeltaStatus?: (id: string, status: DeltaStatus) => Promise<void> | void;
  onOpenModule?: (module: ActiveModule, subTab?: string) => void;
  onDataMutated?: () => Promise<void> | void;
}

type CameraMode = 'iso' | 'follow';

interface AgentSimRuntime {
  id: Exclude<AgentChatId, 'all'>;
  index: number;
  x: number;
  z: number;
  yaw: number;
  waypoints: Vec2Pos[];
  targetActivity: OfficeActivity;
  currentActivity: OfficeActivity;
  targetSpot: 'desk' | 'core' | 'standup' | 'custom';
  nextSwitchAt: number;
  phaseOffset: number;
  waveUntil: number;
  manualHoldUntil: number;
  faceCameraUntil: number;
}

const HQ_CAM_POS = new THREE.Vector3(21, 18.5, 22);
const HQ_CAM_TARGET = new THREE.Vector3(0, 0.7, 0.2);
const SERVER_CAM_POS = new THREE.Vector3(-1.5, 11.5, 5.5);
const SERVER_CAM_TARGET = new THREE.Vector3(SYNC_CORE_POS.x, 1.0, SYNC_CORE_POS.z);
const DEFAULT_FOLLOW_OFFSET = new THREE.Vector3(8.5, 8.2, 9.2);

function getActivityBubbleText(
  activity: OfficeActivity,
  status: StationLiveStatus,
  moving: boolean,
  targetSpot?: AgentSimRuntime['targetSpot'],
  isWaving?: boolean
): string {
  if (isWaving) return 'HI!';
  if (moving) {
    if (activity === 'Checking Core' || targetSpot === 'core') return 'TO CORE';
    if (activity === 'Stand-Up' || targetSpot === 'standup') return 'TO BRIEF';
    if (targetSpot === 'custom') return 'ON MY WAY';
    if (targetSpot === 'desk') return 'TO DESK';
    return 'MOVING';
  }
  if (activity === 'Chatting') return 'CHATTING';
  if (activity === 'At Spot') return 'READY';
  if (status === 'Needs Triage' && activity !== 'Checking Core' && activity !== 'Stand-Up') {
    return 'TRIAGE!';
  }
  switch (activity) {
    case 'Checking Core':
      return 'CHECKING CORE';
    case 'Stand-Up':
      return 'STAND-UP';
    case 'Typing':
      return 'TYPING...';
    case 'Working':
      return 'WORKING';
    case 'Triage':
      return 'TRIAGE!';
    default:
      return 'IDLE';
  }
}

export const DeltaOffice3D: React.FC<DeltaOffice3DProps> = ({
  deltas,
  monitorState,
  selectedStationId = null,
  deltaSyncing = false,
  compact = false,
  fullViewport = false,
  operatorName = 'IT Operator',
  onSelectStation,
  onTriggerSync,
  onUpdateDeltaStatus,
  onOpenModule,
  onDataMutated,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasMountRef = useRef<HTMLDivElement | null>(null);

  const [activeAgentId, setActiveAgentId] = useState<Exclude<AgentChatId, 'all'>>(
    () =>
      OFFICE_AGENTS.some((a) => a.id === selectedStationId)
        ? (selectedStationId as Exclude<AgentChatId, 'all'>)
        : 'assets-fleet'
  );
  const [cameraMode, setCameraMode] = useState<CameraMode>('iso');
  const [standupMode, setStandupMode] = useState(false);
  const [editLayoutMode, setEditLayoutMode] = useState(false);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [drawerState, setDrawerState] = useState<{
    isOpen: boolean;
    mode: DrawerOpenMode;
  }>({ isOpen: false, mode: 'chat' });
  const [chatPresentation, setChatPresentation] =
    useState<DrawerPresentation>('speech-bubble');
  const [agentActivities, setAgentActivities] = useState<Record<string, OfficeActivity>>(
    () => {
      const init: Record<string, OfficeActivity> = {};
      for (const a of OFFICE_AGENTS) init[a.id] = 'Working';
      return init;
    }
  );
  const [webglError, setWebglError] = useState<string | null>(null);

  // Live snapshots from server deltas + monitorState
  const stations: MonitorStationSnapshot[] = useMemo(
    () => buildStationSnapshots(deltas, monitorState),
    [deltas, monitorState]
  );

  const stationById = useMemo(() => {
    const map = new Map<string, MonitorStationSnapshot>();
    for (const s of stations) map.set(s.id, s);
    return map;
  }, [stations]);

  // Keep local selection synced with external station selection
  useEffect(() => {
    if (
      selectedStationId &&
      OFFICE_AGENTS.some((a) => a.id === selectedStationId)
    ) {
      setActiveAgentId(selectedStationId as Exclude<AgentChatId, 'all'>);
    }
  }, [selectedStationId]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Mutable refs for WebGL loop (no React re-render per frame)
  const layoutRef = useRef<OfficeLayoutMap>(loadOfficeLayout());
  const activeAgentIdRef = useRef<Exclude<AgentChatId, 'all'>>(activeAgentId);
  const cameraModeRef = useRef<CameraMode>(cameraMode);
  const standupModeRef = useRef(standupMode);
  const editLayoutModeRef = useRef(editLayoutMode);
  const deltaSyncingRef = useRef(deltaSyncing);
  const stationByIdRef = useRef(stationById);
  const onSelectStationRef = useRef(onSelectStation);
  const drawerOpenRef = useRef(drawerState.isOpen);
  const drawerModeRef = useRef(drawerState.mode);
  const chatPresentationRef = useRef(chatPresentation);

  activeAgentIdRef.current = activeAgentId;
  cameraModeRef.current = cameraMode;
  standupModeRef.current = standupMode;
  editLayoutModeRef.current = editLayoutMode;
  deltaSyncingRef.current = deltaSyncing;
  stationByIdRef.current = stationById;
  onSelectStationRef.current = onSelectStation;
  drawerOpenRef.current = drawerState.isOpen;
  drawerModeRef.current = drawerState.mode;
  chatPresentationRef.current = chatPresentation;

  // Imperative bridge callbacks from React UI -> Three.js scene
  const resetCamActionRef = useRef<((preset: 'iso' | 'server') => void) | null>(null);
  const resetLayoutActionRef = useRef<(() => void) | null>(null);
  const triggerFollowGlideRef = useRef<(() => void) | null>(null);
  const positionSpeechBubbleRef = useRef<(() => void) | null>(null);
  const commandAgentActionRef = useRef<
    ((agentId: Exclude<AgentChatId, 'all'>, action: 'wave' | 'desk' | 'core' | 'standup') => void) | null
  >(null);

  // Direct DOM refs for projected agent head bubbles & speech bubble popover (zero React re-renders per frame)
  const bubbleElRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const bubbleLabelRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const syncCoreBubbleRef = useRef<HTMLDivElement | null>(null);
  const speechBubbleHostRef = useRef<HTMLDivElement | null>(null);
  const speechBubbleLeftTailRef = useRef<HTMLDivElement | null>(null);
  const speechBubbleRightTailRef = useRef<HTMLDivElement | null>(null);
  const speechBubbleTopTailRef = useRef<HTMLDivElement | null>(null);
  const speechBubbleBottomTailRef = useRef<HTMLDivElement | null>(null);

  // Mount isolated Three.js canvas & simulation loop once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const softwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !softwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('WebGL could not be initialized in this browser environment.');
      return;
    }

    renderer.setPixelRatio(softwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = !softwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const envTex = setupStudioLightingAndEnv(renderer, scene, softwareGl);

    const width = Math.max(320, mount.clientWidth);
    const height = Math.max(260, mount.clientHeight);
    const camera = new THREE.PerspectiveCamera(31, width / height, 0.25, 160);
    camera.position.copy(HQ_CAM_POS);
    renderer.setSize(width, height, false);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(HQ_CAM_TARGET);
    controls.enableDamping = !softwareGl;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.44;
    controls.minPolarAngle = Math.PI * 0.14;
    controls.minDistance = 8.5;
    controls.maxDistance = 44;
    controls.update();

    // Build Static Architectural Shell & Sync Core
    const { shellGroup, editGrid } = buildOfficeShell(renderer);
    scene.add(shellGroup);

    const syncCoreRefs = buildSyncCoreGroup();
    scene.add(syncCoreRefs.group);

    const walkMarkerRefs = buildWalkMarkerGroup();
    scene.add(walkMarkerRefs.group);

    // Build Draggable Desks
    const deskMap = new Map<string, DeskVisualRefs>();
    const draggableObjects = new Map<string, THREE.Group>();
    const propOutlines: THREE.LineSegments[] = [];

    for (const agent of OFFICE_AGENTS) {
      const deskRefs = buildDeskGroup(agent);
      const pos = layoutRef.current[agent.draggableId] || agent.defaultDeskPos;
      deskRefs.group.position.set(pos.x, 0, pos.z);
      scene.add(deskRefs.group);
      deskMap.set(agent.id, deskRefs);
      draggableObjects.set(agent.draggableId, deskRefs.group);
    }

    // Build Draggable Props
    for (const prop of OFFICE_PROPS) {
      const { group, editOutline } = buildOfficePropGroup(prop);
      const pos = layoutRef.current[prop.id] || prop.defaultPos;
      group.position.set(pos.x, 0, pos.z);
      scene.add(group);
      draggableObjects.set(prop.id, group);
      propOutlines.push(editOutline);
    }

    // Build 6 Animated Agent Rigs
    const agentRigMap = new Map<string, AgentRigRefs>();
    const agentSims: AgentSimRuntime[] = OFFICE_AGENTS.map((agent, idx) => {
      const rig = buildAgentRig(agent);
      const seat = getAgentSeatPos(agent, layoutRef.current);
      rig.root.position.set(seat.x, 0, seat.z);
      rig.root.rotation.y = Math.PI; // Facing desk monitor (-Z)
      scene.add(rig.root);
      agentRigMap.set(agent.id, rig);
      return {
        id: agent.id,
        index: idx,
        x: seat.x,
        z: seat.z,
        yaw: Math.PI,
        waypoints: [],
        targetActivity: agent.idleActivities[0],
        currentActivity: agent.idleActivities[0],
        targetSpot: 'desk',
        nextSwitchAt: 4 + idx * 2.7,
        phaseOffset: idx * 1.37,
        waveUntil: 0,
        manualHoldUntil: 0,
        faceCameraUntil: 0,
      };
    });

    // Pre-built raycast target lists (avoid per-frame array allocations)
    const agentPickTargets: THREE.Object3D[] = Array.from(agentRigMap.values()).map(
      (rig) => rig.root
    );
    const deskPickTargets: THREE.Object3D[] = Array.from(deskMap.values()).map(
      (desk) => desk.group
    );
    const interactivePropTargets: THREE.Object3D[] = [syncCoreRefs.group];
    const confTableGroup = draggableObjects.get('prop-conference-table');
    if (confTableGroup) interactivePropTargets.push(confTableGroup);
    const hoverPickTargets: THREE.Object3D[] = [
      ...agentPickTargets,
      ...deskPickTargets,
      ...interactivePropTargets,
    ];

    // Camera transition state & manual interaction tracking
    const desiredCamPos = HQ_CAM_POS.clone();
    const desiredCamTarget = HQ_CAM_TARGET.clone();
    const followOffset = DEFAULT_FOLLOW_OFFSET.clone();
    let userOrbiting = false;
    let cameraGlidingToPreset = false;
    let lastStandupState = standupModeRef.current;

    const handleControlStart = () => {
      userOrbiting = true;
      cameraGlidingToPreset = false;
    };
    const handleControlEnd = () => {
      userOrbiting = false;
      if (cameraModeRef.current === 'follow') {
        followOffset.subVectors(camera.position, controls.target);
        if (followOffset.lengthSq() < 25) {
          followOffset.copy(DEFAULT_FOLLOW_OFFSET);
        }
      }
    };
    controls.addEventListener('start', handleControlStart);
    controls.addEventListener('end', handleControlEnd);

    resetCamActionRef.current = (preset: 'iso' | 'server') => {
      if (preset === 'server') {
        desiredCamPos.copy(SERVER_CAM_POS);
        desiredCamTarget.copy(SERVER_CAM_TARGET);
      } else {
        desiredCamPos.copy(HQ_CAM_POS);
        desiredCamTarget.copy(HQ_CAM_TARGET);
      }
      cameraGlidingToPreset = true;
    };

    triggerFollowGlideRef.current = () => {
      cameraGlidingToPreset = true;
    };

    resetLayoutActionRef.current = () => {
      const defaults = resetOfficeLayout();
      layoutRef.current = defaults;
      for (const agent of OFFICE_AGENTS) {
        const grp = draggableObjects.get(agent.draggableId);
        const pos = defaults[agent.draggableId];
        if (grp && pos) grp.position.set(pos.x, 0, pos.z);
      }
      for (const prop of OFFICE_PROPS) {
        const grp = draggableObjects.get(prop.id);
        const pos = defaults[prop.id];
        if (grp && pos) grp.position.set(pos.x, 0, pos.z);
      }
      // Route non-moving agents smoothly to updated desk/standup spots
      for (const sim of agentSims) {
        const cfg = OFFICE_AGENTS[sim.index];
        if (sim.targetSpot === 'desk') {
          const dest = getAgentSeatPos(cfg, layoutRef.current);
          sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
        } else if (sim.targetSpot === 'standup') {
          const dest = getAgentStandupPos(sim.index, layoutRef.current);
          sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
        }
      }
    };

    let walkTargetPos: Vec2Pos | null = null;
    let walkTargetAgentId: string | null = null;
    let hoveredAgentId: string | null = null;
    let lastHoverRaycastAt = 0;

    // Raycasting & Pointer Dragging (Edit Layout + Interactive Agents & Click-to-Walk)
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const dragIntersect = new THREE.Vector3();
    const floorClickPoint = new THREE.Vector3();
    const projVec = new THREE.Vector3();

    let draggingId: string | null = null;
    const dragOffset = new THREE.Vector2();
    let pointerDownClientX = 0;
    let pointerDownClientY = 0;

    let elapsed = 0;

    commandAgentActionRef.current = (agentId, action) => {
      const sim = agentSims.find((s) => s.id === agentId);
      if (!sim) return;
      const cfg = OFFICE_AGENTS[sim.index];
      if (action === 'wave') {
        sim.waveUntil = elapsed + 1.65;
        sim.faceCameraUntil = elapsed + 2.5;
        return;
      }
      if (action === 'desk') {
        walkTargetPos = null;
        walkTargetAgentId = null;
        sim.targetSpot = 'desk';
        sim.targetActivity = cfg.idleActivities[0];
        sim.manualHoldUntil = elapsed + 10;
        sim.nextSwitchAt = elapsed + 16;
        const seatDest = getAgentSeatPos(cfg, layoutRef.current);
        sim.waypoints = buildWalkPath3D(sim.x, sim.z, seatDest.x, seatDest.z);
        return;
      }
      if (action === 'core') {
        walkTargetPos = null;
        walkTargetAgentId = null;
        sim.targetSpot = 'core';
        sim.targetActivity = 'Checking Core';
        sim.manualHoldUntil = elapsed + 16;
        sim.nextSwitchAt = elapsed + 16;
        const coreDest = getAgentCorePos(cfg);
        sim.waypoints = buildWalkPath3D(sim.x, sim.z, coreDest.x, coreDest.z);
        return;
      }
      if (action === 'standup') {
        walkTargetPos = null;
        walkTargetAgentId = null;
        sim.targetSpot = 'standup';
        sim.targetActivity = 'Stand-Up';
        sim.manualHoldUntil = elapsed + 18;
        sim.nextSwitchAt = elapsed + 18;
        const standupDest = getAgentStandupPos(sim.index, layoutRef.current);
        sim.waypoints = buildWalkPath3D(sim.x, sim.z, standupDest.x, standupDest.z);
      }
    };

    const updatePointerNdc = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownClientX = e.clientX;
      pointerDownClientY = e.clientY;
      updatePointerNdc(e);
      raycaster.setFromCamera(pointerNdc, camera);

      if (editLayoutModeRef.current) {
        const roots = Array.from(draggableObjects.values());
        const hits = raycaster.intersectObjects(roots, true);
        if (hits.length > 0) {
          const hitId = hits[0].object.userData.draggableId as string | undefined;
          if (hitId && draggableObjects.has(hitId)) {
            const targetGrp = draggableObjects.get(hitId)!;
            if (raycaster.ray.intersectPlane(floorPlane, dragIntersect)) {
              draggingId = hitId;
              dragOffset.set(
                targetGrp.position.x - dragIntersect.x,
                targetGrp.position.z - dragIntersect.z
              );
              controls.enabled = false;
              renderer.domElement.style.cursor = 'grabbing';
            }
          }
        }
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (!editLayoutModeRef.current) {
        if (userOrbiting) {
          renderer.domElement.style.cursor = 'grabbing';
          hoveredAgentId = null;
          return;
        }
        if (e.target !== renderer.domElement) {
          hoveredAgentId = null;
          return;
        }
        const nowMs = performance.now();
        if (nowMs - lastHoverRaycastAt < 45) return;
        lastHoverRaycastAt = nowMs;

        updatePointerNdc(e);
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(hoverPickTargets, true);
        if (hits.length > 0) {
          const hitData = hits[0].object.userData;
          hoveredAgentId = (hitData.stationId as string | undefined) || null;
          renderer.domElement.style.cursor =
            hitData.stationId || hitData.interactiveKind ? 'pointer' : 'grab';
        } else {
          hoveredAgentId = null;
          renderer.domElement.style.cursor = 'grab';
        }
        return;
      }

      updatePointerNdc(e);
      raycaster.setFromCamera(pointerNdc, camera);

      if (draggingId) {
        const targetGrp = draggableObjects.get(draggingId);
        if (targetGrp && raycaster.ray.intersectPlane(floorPlane, dragIntersect)) {
          const clamped = clampAndSnapOfficePos(
            draggingId,
            dragIntersect.x + dragOffset.x,
            dragIntersect.z + dragOffset.y
          );
          targetGrp.position.set(clamped.x, 0, clamped.z);
          layoutRef.current[draggingId] = clamped;
        }
        return;
      }

      const roots = Array.from(draggableObjects.values());
      const hits = raycaster.intersectObjects(roots, true);
      renderer.domElement.style.cursor = hits.length > 0 ? 'grab' : 'default';
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (draggingId) {
        saveOfficeLayout(layoutRef.current);
        const movedId = draggingId;
        draggingId = null;
        controls.enabled = true;
        renderer.domElement.style.cursor = 'grab';

        // Re-route affected agent(s) to moved desk or conference table
        for (const sim of agentSims) {
          const cfg = OFFICE_AGENTS[sim.index];
          if (movedId === cfg.draggableId && sim.targetSpot === 'desk') {
            const dest = getAgentSeatPos(cfg, layoutRef.current);
            sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
          } else if (movedId === 'prop-conference-table' && sim.targetSpot === 'standup') {
            const dest = getAgentStandupPos(sim.index, layoutRef.current);
            sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
          }
        }
        return;
      }

      // Quick click (not an orbit drag) directly on the 3D canvas
      const distMoved = Math.hypot(
        e.clientX - pointerDownClientX,
        e.clientY - pointerDownClientY
      );
      if (
        distMoved < 6 &&
        !editLayoutModeRef.current &&
        e.target === renderer.domElement
      ) {
        updatePointerNdc(e);
        raycaster.setFromCamera(pointerNdc, camera);

        // 1. Direct click on an Agent rig: select + wave, or open Speech Bubble Chat if already selected
        const agentHits = raycaster.intersectObjects(agentPickTargets, true);
        if (agentHits.length > 0) {
          const stationId = agentHits[0].object.userData.stationId as
            | Exclude<AgentChatId, 'all'>
            | undefined;
          if (stationId) {
            const wasSelected = activeAgentIdRef.current === stationId;
            commandAgentActionRef.current?.(stationId, 'wave');
            setActiveAgentId(stationId);
            setCameraMode('follow');
            cameraGlidingToPreset = true;
            onSelectStationRef.current(stationId);
            if (wasSelected) {
              setChatPresentation('speech-bubble');
              setDrawerState({ isOpen: true, mode: 'chat' });
            }
            return;
          }
        }

        // 2. Click on Sync Core or Conference Table: dispatch selected agent there
        const propHits = raycaster.intersectObjects(interactivePropTargets, true);
        if (propHits.length > 0) {
          const kind = propHits[0].object.userData.interactiveKind as
            | 'sync-core'
            | 'conference-table'
            | undefined;
          if (kind === 'sync-core') {
            commandAgentActionRef.current?.(activeAgentIdRef.current, 'core');
            return;
          }
          if (kind === 'conference-table') {
            commandAgentActionRef.current?.(activeAgentIdRef.current, 'standup');
            return;
          }
        }

        // 3. Click on a Desk: select that agent and return them to work at their desk
        const deskHits = raycaster.intersectObjects(deskPickTargets, true);
        if (deskHits.length > 0) {
          const stationId = deskHits[0].object.userData.stationId as
            | Exclude<AgentChatId, 'all'>
            | undefined;
          if (stationId) {
            setActiveAgentId(stationId);
            setCameraMode('follow');
            cameraGlidingToPreset = true;
            onSelectStationRef.current(stationId);
            commandAgentActionRef.current?.(stationId, 'desk');
            return;
          }
        }

        // 4. Click on HQ Floor: walk the currently selected agent to that spot
        if (raycaster.ray.intersectPlane(floorPlane, floorClickPoint)) {
          const rawX = floorClickPoint.x;
          const rawZ = floorClickPoint.z;
          if (
            rawX >= OFFICE_BOUNDS.minX &&
            rawX <= OFFICE_BOUNDS.maxX &&
            rawZ >= OFFICE_BOUNDS.minZ &&
            rawZ <= OFFICE_BOUNDS.maxZ
          ) {
            let tx = Math.max(OFFICE_BOUNDS.minX + 0.4, Math.min(OFFICE_BOUNDS.maxX - 0.4, rawX));
            let tz = Math.max(OFFICE_BOUNDS.minZ + 0.4, Math.min(OFFICE_BOUNDS.maxZ - 0.4, rawZ));

            // Keep clear of server room glass walls & racks
            if (Math.abs(tx - SERVER_ROOM_ZONE.maxX) < 0.65 && tz <= SERVER_ROOM_ZONE.maxZ + 0.4) {
              tx = tx < SERVER_ROOM_ZONE.maxX ? SERVER_ROOM_ZONE.maxX - 0.75 : SERVER_ROOM_ZONE.maxX + 0.75;
            }
            if (tx < SERVER_ROOM_ZONE.maxX && Math.abs(tz - SERVER_ROOM_ZONE.maxZ) < 0.65) {
              tz = tz < SERVER_ROOM_ZONE.maxZ ? SERVER_ROOM_ZONE.maxZ - 0.75 : SERVER_ROOM_ZONE.maxZ + 0.75;
            }
            if (tx < -10.8 && tz < -1.5) {
              tx = -10.5;
            }

            const selectedSim = agentSims.find(
              (s) => s.id === activeAgentIdRef.current
            );
            if (selectedSim) {
              walkTargetPos = { x: tx, z: tz };
              walkTargetAgentId = selectedSim.id;
              walkMarkerRefs.group.position.set(tx, 0, tz);
              selectedSim.targetSpot = 'custom';
              selectedSim.targetActivity = 'At Spot';
              selectedSim.manualHoldUntil = elapsed + 15;
              selectedSim.nextSwitchAt = elapsed + 15;
              selectedSim.faceCameraUntil = elapsed + 4;
              selectedSim.waypoints = buildWalkPath3D(selectedSim.x, selectedSim.z, tx, tz);
            }
          }
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);

    // ResizeObserver for crisp container tracking
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = Math.max(260, Math.floor(entry.contentRect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
    });
    resizeObserver.observe(mount);

    // Context lost/restored safeguard
    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      setWebglError('3D viewport context paused by browser graphics driver.');
    };
    const handleContextRestored = () => {
      setWebglError(null);
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    // Animation Loop
    let rafId = 0;
    let fenceTimer = 0;
    let disposed = false;
    let prevTime = performance.now();
    let lastActivitySync = 0;

    const scheduleNextFrame = () => {
      if (disposed) return;
      if (softwareGl) {
        fenceTimer = window.setTimeout(() => {
          if (!disposed) {
            rafId = window.requestAnimationFrame(tick);
          }
        }, 80);
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const tick = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.08, Math.max(0.001, (now - prevTime) / 1000));
      prevTime = now;
      elapsed += dt;

      const isEditing = editLayoutModeRef.current;
      const isSyncing = deltaSyncingRef.current;
      const isStandup = standupModeRef.current;
      const currentSelected = activeAgentIdRef.current;

      editGrid.visible = isEditing;
      for (const outline of propOutlines) {
        outline.visible = isEditing;
      }

      // Check global Stand-Up toggle change
      if (isStandup !== lastStandupState) {
        lastStandupState = isStandup;
        walkTargetPos = null;
        walkTargetAgentId = null;
        for (const sim of agentSims) {
          const cfg = OFFICE_AGENTS[sim.index];
          sim.manualHoldUntil = 0;
          if (isStandup) {
            sim.targetSpot = 'standup';
            sim.targetActivity = 'Stand-Up';
            const dest = getAgentStandupPos(sim.index, layoutRef.current);
            sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
          } else {
            sim.targetSpot = 'desk';
            sim.targetActivity = cfg.idleActivities[0];
            sim.nextSwitchAt = elapsed + 6 + sim.index * 3;
            const dest = getAgentSeatPos(cfg, layoutRef.current);
            sim.waypoints = buildWalkPath3D(sim.x, sim.z, dest.x, dest.z);
          }
        }
      }

      // Check if any station has critical alerts -> Sync Core pulse
      let anyNeedsTriage = false;
      for (const st of stationByIdRef.current.values()) {
        if (st.status === 'Needs Triage') {
          anyNeedsTriage = true;
          break;
        }
      }
      updateSyncCoreVisuals(syncCoreRefs, elapsed, isSyncing, anyNeedsTriage);

      // Update Agents Routing, Movement, and Skeletal Animation
      let activitiesChanged = false;
      for (const sim of agentSims) {
        const cfg = OFFICE_AGENTS[sim.index];
        const snapshot = stationByIdRef.current.get(cfg.id);
        const liveStatus: StationLiveStatus = snapshot?.status || 'Idle';

        const isChattingHere =
          drawerOpenRef.current &&
          chatPresentationRef.current === 'speech-bubble' &&
          cfg.id === currentSelected;
        const isWaving = elapsed < sim.waveUntil;
        const isHeldByUser = elapsed < sim.manualHoldUntil;

        // Decide autonomous routing transitions when not busy chatting or manually commanded
        if (isSyncing && sim.targetSpot !== 'core' && !isStandup) {
          sim.targetSpot = 'core';
          sim.targetActivity = 'Checking Core';
          const coreDest = getAgentCorePos(cfg);
          sim.waypoints = buildWalkPath3D(sim.x, sim.z, coreDest.x, coreDest.z);
        } else if (
          !isStandup &&
          !isSyncing &&
          !isChattingHere &&
          !isHeldByUser &&
          elapsed >= sim.nextSwitchAt
        ) {
          if (sim.targetSpot === 'core' || sim.targetSpot === 'custom') {
            sim.targetSpot = 'desk';
            sim.targetActivity =
              liveStatus === 'Needs Triage'
                ? 'Triage'
                : cfg.idleActivities[(Math.floor(elapsed) + sim.index) % 2];
            const seatDest = getAgentSeatPos(cfg, layoutRef.current);
            sim.waypoints = buildWalkPath3D(sim.x, sim.z, seatDest.x, seatDest.z);
            sim.nextSwitchAt = elapsed + (liveStatus === 'Needs Triage' ? 11 : 18 + sim.index * 2.5);
          } else {
            const shouldVisitCore =
              liveStatus === 'Needs Triage'
                ? true
                : Math.floor((elapsed + sim.index * 5) / 14) % 3 === 0;

            if (shouldVisitCore) {
              sim.targetSpot = 'core';
              sim.targetActivity = 'Checking Core';
              const coreDest = getAgentCorePos(cfg);
              sim.waypoints = buildWalkPath3D(sim.x, sim.z, coreDest.x, coreDest.z);
              sim.nextSwitchAt = elapsed + 7.5;
            } else {
              sim.targetActivity =
                liveStatus === 'Needs Triage'
                  ? 'Triage'
                  : liveStatus === 'New Deltas'
                  ? 'Typing'
                  : cfg.idleActivities[(sim.targetActivity === 'Typing' ? 1 : 0)];
              sim.nextSwitchAt = elapsed + 10 + sim.index * 1.8;
            }
          }
        }

        // Follow waypoints
        let moving = false;
        if (sim.waypoints.length > 0) {
          moving = true;
          const nextPt = sim.waypoints[0];
          const dx = nextPt.x - sim.x;
          const dz = nextPt.z - sim.z;
          const dist = Math.hypot(dx, dz);
          const speed =
            sim.targetSpot === 'custom'
              ? 3.35
              : liveStatus === 'Needs Triage'
              ? 3.5
              : 2.75;
          const step = speed * dt;

          if (dist <= step) {
            sim.x = nextPt.x;
            sim.z = nextPt.z;
            sim.waypoints.shift();
            if (sim.waypoints.length === 0) {
              moving = false;
              if (walkTargetAgentId === sim.id) {
                walkTargetPos = null;
                walkTargetAgentId = null;
              }
            }
          } else {
            sim.x += (dx / dist) * step;
            sim.z += (dz / dist) * step;
            const targetHeading = Math.atan2(dx, dz);
            const diff = Math.atan2(
              Math.sin(targetHeading - sim.yaw),
              Math.cos(targetHeading - sim.yaw)
            );
            sim.yaw += diff * Math.min(1, dt * 11);
          }
        } else {
          // Turn cleanly toward camera (when chatting/waving), Sync Core, Conference Table, or Desk Monitor
          let lookYaw = Math.PI;
          if (isChattingHere || isWaving || elapsed < sim.faceCameraUntil) {
            lookYaw = Math.atan2(camera.position.x - sim.x, camera.position.z - sim.z);
          } else if (sim.targetSpot === 'core') {
            lookYaw = Math.atan2(SYNC_CORE_POS.x - sim.x, SYNC_CORE_POS.z - sim.z);
          } else if (sim.targetSpot === 'standup') {
            const tbl = layoutRef.current['prop-conference-table'] || {
              x: -9.2,
              z: 4.4,
            };
            lookYaw = Math.atan2(tbl.x - sim.x, tbl.z - sim.z);
          } else if (sim.targetSpot === 'custom') {
            lookYaw = Math.atan2(camera.position.x - sim.x, camera.position.z - sim.z);
          } else {
            // Facing north toward desk monitors
            lookYaw = Math.PI;
          }
          const diff = Math.atan2(
            Math.sin(lookYaw - sim.yaw),
            Math.cos(lookYaw - sim.yaw)
          );
          sim.yaw += diff * Math.min(1, dt * 8);
        }

        const effectiveActivity: OfficeActivity = isWaving
          ? 'Waving'
          : isChattingHere
          ? 'Chatting'
          : sim.targetActivity;

        if (sim.currentActivity !== effectiveActivity) {
          sim.currentActivity = effectiveActivity;
          activitiesChanged = true;
        }

        const rig = agentRigMap.get(cfg.id);
        if (rig) {
          rig.root.position.set(sim.x, 0, sim.z);
          rig.root.rotation.y = sim.yaw;
          animateAgentRig(rig, {
            moving,
            activity: sim.currentActivity,
            status: liveStatus,
            isSelected: cfg.id === currentSelected,
            isHovered: cfg.id === hoveredAgentId,
            isWaving,
            isChatting: isChattingHere,
            elapsed,
            phaseOffset: sim.phaseOffset,
          });
        }

        const deskRefs = deskMap.get(cfg.id);
        if (deskRefs) {
          updateDeskStatusVisuals(
            deskRefs,
            liveStatus,
            cfg.id === currentSelected,
            isEditing,
            elapsed
          );
        }
      }

      // Throttled sync of activity status strings for React status card
      if (activitiesChanged && elapsed - lastActivitySync > 0.35) {
        lastActivitySync = elapsed;
        const snapshotMap: Record<string, OfficeActivity> = {};
        for (const sim of agentSims) {
          snapshotMap[sim.id] = sim.currentActivity;
        }
        setAgentActivities(snapshotMap);
      }

      // Smooth Camera Follow / Preset Damping
      if (!userOrbiting && !draggingId) {
        if (cameraModeRef.current === 'follow' && !isEditing) {
          const targetSim =
            agentSims.find((s) => s.id === currentSelected) || agentSims[0];
          desiredCamTarget.set(targetSim.x, 1.15, targetSim.z);
          desiredCamPos.copy(desiredCamTarget).add(followOffset);

          controls.target.x = THREE.MathUtils.damp(
            controls.target.x,
            desiredCamTarget.x,
            6.2,
            dt
          );
          controls.target.y = THREE.MathUtils.damp(
            controls.target.y,
            desiredCamTarget.y,
            6.2,
            dt
          );
          controls.target.z = THREE.MathUtils.damp(
            controls.target.z,
            desiredCamTarget.z,
            6.2,
            dt
          );

          camera.position.x = THREE.MathUtils.damp(
            camera.position.x,
            desiredCamPos.x,
            5.5,
            dt
          );
          camera.position.y = THREE.MathUtils.damp(
            camera.position.y,
            desiredCamPos.y,
            5.5,
            dt
          );
          camera.position.z = THREE.MathUtils.damp(
            camera.position.z,
            desiredCamPos.z,
            5.5,
            dt
          );
        } else if (cameraGlidingToPreset) {
          controls.target.x = THREE.MathUtils.damp(
            controls.target.x,
            desiredCamTarget.x,
            6.5,
            dt
          );
          controls.target.y = THREE.MathUtils.damp(
            controls.target.y,
            desiredCamTarget.y,
            6.5,
            dt
          );
          controls.target.z = THREE.MathUtils.damp(
            controls.target.z,
            desiredCamTarget.z,
            6.5,
            dt
          );
          camera.position.x = THREE.MathUtils.damp(
            camera.position.x,
            desiredCamPos.x,
            6.5,
            dt
          );
          camera.position.y = THREE.MathUtils.damp(
            camera.position.y,
            desiredCamPos.y,
            6.5,
            dt
          );
          camera.position.z = THREE.MathUtils.damp(
            camera.position.z,
            desiredCamPos.z,
            6.5,
            dt
          );

          if (
            camera.position.distanceTo(desiredCamPos) < 0.08 &&
            controls.target.distanceTo(desiredCamTarget) < 0.08
          ) {
            cameraGlidingToPreset = false;
          }
        }
      }

      controls.update();
      renderer.render(scene, camera);

      // Project 3D Head & Sync Core Coordinates -> HTML HUD Bubbles (direct DOM transform)
      const viewW = mount.clientWidth;
      const viewH = mount.clientHeight;
      const speechOpenForSelected =
        drawerOpenRef.current && chatPresentationRef.current === 'speech-bubble';

      for (const sim of agentSims) {
        const el = bubbleElRefs.current[sim.id];
        if (!el) continue;
        const rig = agentRigMap.get(sim.id);
        if (!rig) continue;

        if (speechOpenForSelected && sim.id === currentSelected) {
          el.style.display = 'none';
          continue;
        }

        projVec.set(sim.x, rig.headAnchorY + 0.35, sim.z).project(camera);
        if (projVec.z > 1 || projVec.z < -1) {
          el.style.display = 'none';
          continue;
        }
        const sx = (projVec.x * 0.5 + 0.5) * viewW;
        const sy = (-projVec.y * 0.5 + 0.5) * viewH;

        el.style.display = 'flex';
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;

        const labelEl = bubbleLabelRefs.current[sim.id];
        if (labelEl) {
          const snapshot = stationByIdRef.current.get(sim.id);
          const status: StationLiveStatus = snapshot?.status || 'Idle';
          const text = getActivityBubbleText(
            sim.currentActivity,
            status,
            sim.waypoints.length > 0,
            sim.targetSpot,
            elapsed < sim.waveUntil
          );
          if (labelEl.textContent !== text) {
            labelEl.textContent = text;
          }
        }
      }

      updateWalkMarkerVisuals(
        walkMarkerRefs,
        elapsed,
        Boolean(walkTargetPos) && !isEditing
      );

      if (syncCoreBubbleRef.current) {
        projVec.set(SYNC_CORE_POS.x, 2.55, SYNC_CORE_POS.z).project(camera);
        if (projVec.z > 1 || projVec.z < -1) {
          syncCoreBubbleRef.current.style.display = 'none';
        } else {
          const sx = (projVec.x * 0.5 + 0.5) * viewW;
          const sy = (-projVec.y * 0.5 + 0.5) * viewH;
          syncCoreBubbleRef.current.style.display = 'flex';
          syncCoreBubbleRef.current.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        }
      }

      updateSpeechBubblePosition();

      scheduleNextFrame();
    };

    const updateSpeechBubblePosition = () => {
      const hostEl = speechBubbleHostRef.current;
      if (
        !hostEl ||
        !drawerOpenRef.current ||
        chatPresentationRef.current !== 'speech-bubble'
      ) {
        return;
      }

      const leftTail = speechBubbleLeftTailRef.current;
      const rightTail = speechBubbleRightTailRef.current;
      const topTail = speechBubbleTopTailRef.current;
      const bottomTail = speechBubbleBottomTailRef.current;
      if (leftTail) leftTail.style.display = 'none';
      if (rightTail) rightTail.style.display = 'none';
      if (topTail) topTail.style.display = 'none';
      if (bottomTail) bottomTail.style.display = 'none';

      const viewW = mount.clientWidth;
      const viewH = mount.clientHeight;

      if (viewW < 640) {
        hostEl.style.transform = '';
        if (bottomTail) {
          bottomTail.style.display = 'block';
          bottomTail.style.left = '50%';
          bottomTail.style.transform = 'translateX(-50%) rotate(45deg)';
        }
        return;
      }

      const bubbleW = hostEl.offsetWidth || 376;
      const bubbleH = hostEl.offsetHeight || 420;
      const targetSim =
        agentSims.find((s) => s.id === activeAgentIdRef.current) || agentSims[0];
      const rig = agentRigMap.get(targetSim.id);
      const headY = rig ? rig.headAnchorY + 0.08 : 1.75;

      projVec.set(targetSim.x, headY, targetSim.z).project(camera);
      const inFront = projVec.z >= -1 && projVec.z <= 1;
      const ax = inFront ? (projVec.x * 0.5 + 0.5) * viewW : 180;
      const ay = inFront ? (-projVec.y * 0.5 + 0.5) * viewH : viewH - 80;

      const gap = 36;
      const rightSpace = viewW - (ax + gap) - 14;
      const leftSpace = ax - gap - 14;
      const placeRight =
        rightSpace >= bubbleW
          ? ax <= viewW * 0.55 || leftSpace < bubbleW
          : rightSpace >= leftSpace;

      const bx = placeRight
        ? Math.min(viewW - bubbleW - 14, Math.max(14, ax + gap))
        : Math.max(14, Math.min(viewW - bubbleW - 14, ax - bubbleW - gap));

      const minTop = 58;
      const maxTop = Math.max(minTop, viewH - bubbleH - 86);
      const by = Math.min(maxTop, Math.max(minTop, ay - bubbleH * 0.44));

      hostEl.style.transform = `translate3d(${Math.round(bx)}px, ${Math.round(by)}px, 0)`;

      if (ax <= bx + 12 && leftTail) {
        const tailTop = Math.min(bubbleH - 40, Math.max(40, ay - by)) - 8;
        leftTail.style.display = 'block';
        leftTail.style.top = `${Math.round(tailTop)}px`;
      } else if (ax >= bx + bubbleW - 12 && rightTail) {
        const tailTop = Math.min(bubbleH - 40, Math.max(40, ay - by)) - 8;
        rightTail.style.display = 'block';
        rightTail.style.top = `${Math.round(tailTop)}px`;
      } else if (ay >= by + bubbleH * 0.5 && bottomTail) {
        const tailLeft = Math.min(bubbleW - 40, Math.max(40, ax - bx)) - 8;
        bottomTail.style.display = 'block';
        bottomTail.style.left = `${Math.round(tailLeft)}px`;
        bottomTail.style.transform = 'rotate(45deg)';
      } else if (topTail) {
        const tailLeft = Math.min(bubbleW - 40, Math.max(40, ax - bx)) - 8;
        topTail.style.display = 'block';
        topTail.style.left = `${Math.round(tailLeft)}px`;
      }
    };

    positionSpeechBubbleRef.current = updateSpeechBubblePosition;

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(fenceTimer);
      resizeObserver.disconnect();
      controls.removeEventListener('start', handleControlStart);
      controls.removeEventListener('end', handleControlEnd);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      controls.dispose();
      disposeSceneResources(scene, renderer, envTex);
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (drawerState.isOpen && chatPresentation === 'speech-bubble') {
      positionSpeechBubbleRef.current?.();
    }
  }, [drawerState.isOpen, drawerState.mode, chatPresentation, activeAgentId, isFullscreen, compact]);

  const handleSelectAndFollow = (agentId: Exclude<AgentChatId, 'all'>) => {
    setActiveAgentId(agentId);
    onSelectStation(agentId);
    commandAgentActionRef.current?.(agentId, 'wave');
    if (!editLayoutMode) {
      setCameraMode('follow');
      triggerFollowGlideRef.current?.();
    }
  };

  const handleToggleCameraMode = (mode: CameraMode) => {
    setCameraMode(mode);
    if (mode === 'iso') {
      resetCamActionRef.current?.('iso');
    } else {
      triggerFollowGlideRef.current?.();
    }
  };

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be disallowed in sandboxed iframes
    }
  };

  const activeAgentCfg =
    OFFICE_AGENTS.find((a) => a.id === activeAgentId) || OFFICE_AGENTS[0];
  const activeSnapshot = stationById.get(activeAgentId) || null;
  const activeStatus: StationLiveStatus = activeSnapshot?.status || 'Idle';
  const activeActivity = agentActivities[activeAgentId] || 'Working';
  const heightClass = isFullscreen
    ? 'h-screen w-screen'
    : compact
    ? 'h-[500px]'
    : fullViewport
    ? 'h-[calc(100vh-12.5rem)] min-h-[540px]'
    : 'h-[620px]';

  return (
    <div
      ref={containerRef}
      className={`relative w-full ${heightClass} rounded-xl border border-slate-800 bg-[#0b1120] overflow-hidden select-none`}
    >
      {/* Isolated WebGL Mount */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      {/* Projected 3D Agent Speech / Status Bubbles */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden z-10">
        {OFFICE_AGENTS.map((agent) => {
          const snap = stationById.get(agent.id);
          const status: StationLiveStatus = snap?.status || 'Idle';
          const isSelected = activeAgentId === agent.id;
          const dotColor =
            status === 'Needs Triage'
              ? 'bg-rose-500'
              : status === 'New Deltas'
              ? 'bg-amber-400'
              : 'bg-emerald-400';

          return (
            <div
              key={agent.id}
              ref={(el) => {
                bubbleElRefs.current[agent.id] = el;
              }}
              style={{ display: 'none' }}
              className={`pointer-events-auto absolute top-0 left-0 flex flex-col items-center gap-0.5 transition-opacity ${
                drawerState.isOpen ? 'opacity-80' : 'opacity-100'
              }`}
            >
              <button
                type="button"
                onClick={() => handleSelectAndFollow(agent.id)}
                className="flex flex-col items-center gap-0.5"
              >
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border shadow-md whitespace-nowrap ${
                    status === 'Needs Triage'
                      ? 'bg-rose-950/95 border-rose-500/80 text-rose-200'
                      : status === 'New Deltas'
                      ? 'bg-amber-950/95 border-amber-500/70 text-amber-200'
                      : isSelected
                      ? 'bg-sky-950/95 border-sky-400 text-sky-200'
                      : 'bg-slate-950/90 border-slate-700 text-slate-200'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                  <span
                    ref={(el) => {
                      bubbleLabelRefs.current[agent.id] = el;
                    }}
                  >
                    WORKING
                  </span>
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap ${
                    isSelected
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'bg-slate-900/90 text-slate-200 border border-slate-700/80'
                  }`}
                >
                  {agent.shortName}
                  {snap && snap.unacknowledgedCount > 0 ? ` (${snap.unacknowledgedCount})` : ''}
                </span>
              </button>
              {isSelected && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChatPresentation('speech-bubble');
                    setDrawerState({ isOpen: true, mode: 'chat' });
                  }}
                  aria-label={`Open speech bubble chat with ${agent.shortName}`}
                  title={`Chat with ${agent.shortName}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-orange-600 hover:bg-orange-500 text-white text-[10px] font-semibold shadow-md border border-orange-400/70 transition-colors"
                >
                  <MessageSquare className="w-2.5 h-2.5" />
                  <span>Chat</span>
                </button>
              )}
            </div>
          );
        })}

        {/* Sync Core Projected Floating Label */}
        <div
          ref={syncCoreBubbleRef}
          style={{ display: 'none' }}
          className="absolute top-0 left-0 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950/95 border border-sky-500/60 text-[10px] font-mono font-semibold text-sky-300 shadow-lg whitespace-nowrap"
        >
          <Server className="w-3 h-3 text-sky-400" />
          <span>{deltaSyncing ? 'SYNCING CORE...' : 'SYNC CORE · FIRESTORE'}</span>
        </div>
      </div>

      {/* Floating Top Agent Bar + Camera Mode Toggle */}
      <div className="absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        <div className="pointer-events-auto flex items-center gap-1 p-1 rounded-full bg-slate-950/95 border border-slate-800 shadow-xl overflow-x-auto max-w-full">
          {OFFICE_AGENTS.map((agent) => {
            const snap = stationById.get(agent.id);
            const status: StationLiveStatus = snap?.status || 'Idle';
            const isSelected = activeAgentId === agent.id;
            const pending = snap?.unacknowledgedCount ?? 0;
            const dotClass =
              status === 'Needs Triage'
                ? 'bg-rose-500'
                : status === 'New Deltas'
                ? 'bg-amber-400'
                : 'bg-emerald-400';

            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => handleSelectAndFollow(agent.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isSelected
                    ? 'bg-orange-600 text-white'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800/90'
                }`}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                <span>{agent.shortName}</span>
                {pending > 0 && (
                  <span
                    className={`font-mono tabular-nums text-[10px] font-bold px-1 rounded-full ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-800 text-amber-300'
                    }`}
                  >
                    {pending}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          <div className="inline-flex items-center p-0.5 rounded-full bg-slate-950/95 border border-slate-800 shadow-xl">
            <button
              type="button"
              onClick={() => handleToggleCameraMode('iso')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors whitespace-nowrap ${
                cameraMode === 'iso'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Eye className="w-3 h-3" />
              <span>HQ Isometric</span>
            </button>
            <button
              type="button"
              onClick={() => handleToggleCameraMode('follow')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors whitespace-nowrap ${
                cameraMode === 'follow'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Camera className="w-3 h-3" />
              <span>Follow Agent</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen 3D HQ'}
            className="p-2 rounded-full bg-slate-950/95 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 shadow-xl transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Edit Layout Banner */}
      {editLayoutMode && (
        <div className="absolute top-16 left-3 z-20 flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-sky-950/95 border border-sky-500/70 text-xs text-sky-100 shadow-lg">
          <Move className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span className="font-medium">
            Edit Layout Active: Drag any desk, table, sofa, or plant to rearrange the HQ.
          </span>
          <button
            type="button"
            onClick={() => resetLayoutActionRef.current?.()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 border border-sky-600/60 text-[11px] font-semibold text-sky-200 hover:bg-slate-800"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset Layout</span>
          </button>
        </div>
      )}

      {/* WebGL Error Fallback */}
      {webglError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/95 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <AlertTriangle className="w-8 h-8 text-amber-400 mx-auto" />
            <p className="text-sm font-semibold text-white">3D Viewport Unavailable</p>
            <p className="text-xs text-slate-400">{webglError}</p>
          </div>
        </div>
      )}

      {/* Bottom Selected Agent Status Card & Collapsible Toolbar */}
      <div className="absolute bottom-3 left-3 right-3 z-20 flex flex-col gap-2 pointer-events-none">
        <div className="flex flex-wrap items-end justify-between gap-2">
          {/* Compact Selected Agent Card */}
          <div className="pointer-events-auto max-w-md w-full sm:w-auto rounded-xl bg-slate-950/95 border border-slate-800 px-3.5 py-2.5 shadow-2xl flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    activeStatus === 'Needs Triage'
                      ? 'bg-rose-500'
                      : activeStatus === 'New Deltas'
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                  }`}
                />
                <span className="text-xs font-bold text-white truncate">
                  {activeAgentCfg.name}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-sky-300 shrink-0">
                  {activeActivity}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {activeSnapshot?.latestDelta
                  ? activeSnapshot.latestDelta.title
                  : activeAgentCfg.role}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => commandAgentActionRef.current?.(activeAgentId, 'wave')}
                title="Wave at agent"
                aria-label="Wave at agent"
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
              >
                <Hand className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Wave</span>
              </button>
              <button
                type="button"
                onClick={() => commandAgentActionRef.current?.(activeAgentId, 'desk')}
                title="Send agent back to workstation desk"
                aria-label="Send agent to desk"
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
              >
                <Monitor className="w-3.5 h-3.5 text-emerald-400" />
                <span className="hidden sm:inline">Desk</span>
              </button>
              <button
                type="button"
                onClick={() => commandAgentActionRef.current?.(activeAgentId, 'core')}
                title="Send agent to inspect Sync Core"
                aria-label="Send agent to Sync Core"
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5 text-sky-400" />
                <span className="hidden sm:inline">Core</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setChatPresentation('speech-bubble');
                  setDrawerState({ isOpen: true, mode: 'chat' });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-orange-600 text-white hover:bg-orange-700 transition-colors whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Chat</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setChatPresentation('drawer');
                  setDrawerState({ isOpen: true, mode: 'triage' });
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                  (activeSnapshot?.unacknowledgedCount ?? 0) > 0
                    ? 'border-rose-500/80 bg-rose-950/70 text-rose-200 hover:bg-rose-900/70'
                    : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                <span>
                  Triage
                  {activeSnapshot && activeSnapshot.unacknowledgedCount > 0
                    ? ` (${activeSnapshot.unacknowledgedCount})`
                    : ''}
                </span>
              </button>
            </div>
          </div>

          {/* Collapse/Expand Controls Pill */}
          <button
            type="button"
            onClick={() => setControlsCollapsed((prev) => !prev)}
            className="pointer-events-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-950/95 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white shadow-xl"
          >
            {controlsCollapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Show Toolbar</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                <span>Hide Toolbar</span>
              </>
            )}
          </button>
        </div>

        {/* Bottom Command Toolbar */}
        {!controlsCollapsed && (
          <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/95 border border-slate-800 shadow-2xl">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setStandupMode((prev) => !prev);
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                  standupMode
                    ? 'border-orange-500 bg-orange-600/20 text-orange-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>{standupMode ? 'Stand-Up Active' : 'Stand-Up'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCameraMode('iso');
                  resetCamActionRef.current?.('server');
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5 text-sky-400" />
                <span>Sync Core</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCameraMode('iso');
                  resetCamActionRef.current?.('iso');
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset View</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setEditLayoutMode((prev) => {
                    const next = !prev;
                    if (next) {
                      setCameraMode('iso');
                    }
                    return next;
                  });
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                  editLayoutMode
                    ? 'border-sky-400 bg-sky-600 text-white'
                    : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                }`}
              >
                <Move className="w-3.5 h-3.5" />
                <span>{editLayoutMode ? 'Done Editing' : 'Edit Layout'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {onTriggerSync && (
                <button
                  type="button"
                  disabled={deltaSyncing}
                  onClick={onTriggerSync}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-sky-700 bg-sky-950/60 text-sky-200 hover:bg-sky-900/70 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${deltaSyncing ? 'animate-spin' : ''}`} />
                  <span>{deltaSyncing ? 'Syncing...' : 'Sync Now'}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Agent Speech Bubble Popover OR Docked Right-Side Triage/Chat Drawer */}
      {drawerState.isOpen && chatPresentation === 'speech-bubble' ? (
        <div
          ref={speechBubbleHostRef}
          className="animate-speech-bubble-pop pointer-events-auto absolute z-30 left-3 right-3 bottom-[88px] h-[min(390px,calc(100%-148px))] sm:left-0 sm:right-auto sm:top-0 sm:bottom-auto sm:w-[376px] sm:h-[min(435px,calc(100%-146px))] rounded-2xl border-2 border-orange-500/75 bg-slate-950 shadow-[0_22px_60px_rgba(2,6,23,0.78)]"
        >
          {/* Directional Speech Bubble Tails pointing toward the active 3D agent */}
          <div
            ref={speechBubbleLeftTailRef}
            style={{ display: 'none' }}
            aria-hidden="true"
            className="pointer-events-none absolute -left-[9px] w-4 h-4 rotate-45 bg-slate-950 border-l-2 border-b-2 border-orange-500/75 z-0"
          />
          <div
            ref={speechBubbleRightTailRef}
            style={{ display: 'none' }}
            aria-hidden="true"
            className="pointer-events-none absolute -right-[9px] w-4 h-4 rotate-45 bg-slate-950 border-r-2 border-t-2 border-orange-500/75 z-0"
          />
          <div
            ref={speechBubbleTopTailRef}
            style={{ display: 'none' }}
            aria-hidden="true"
            className="pointer-events-none absolute -top-[9px] w-4 h-4 rotate-45 bg-slate-950 border-l-2 border-t-2 border-orange-500/75 z-0"
          />
          <div
            ref={speechBubbleBottomTailRef}
            style={{ display: 'none' }}
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-[9px] w-4 h-4 rotate-45 bg-slate-950 border-r-2 border-b-2 border-orange-500/75 z-0"
          />

          <AgentChatDrawer
            isOpen={drawerState.isOpen}
            mode={drawerState.mode}
            presentation="speech-bubble"
            agentId={activeAgentId}
            deltas={deltas}
            monitorState={monitorState}
            operatorName={operatorName}
            onClose={() => setDrawerState((prev) => ({ ...prev, isOpen: false }))}
            onTogglePresentation={() => setChatPresentation('drawer')}
            onSelectAgent={(id) => handleSelectAndFollow(id)}
            onUpdateDeltaStatus={onUpdateDeltaStatus}
            onOpenModule={onOpenModule}
            onDataMutated={onDataMutated}
          />
        </div>
      ) : (
        <AgentChatDrawer
          isOpen={drawerState.isOpen}
          mode={drawerState.mode}
          presentation="drawer"
          agentId={activeAgentId}
          deltas={deltas}
          monitorState={monitorState}
          operatorName={operatorName}
          onClose={() => setDrawerState((prev) => ({ ...prev, isOpen: false }))}
          onTogglePresentation={() => setChatPresentation('speech-bubble')}
          onSelectAgent={(id) => handleSelectAndFollow(id)}
          onUpdateDeltaStatus={onUpdateDeltaStatus}
          onOpenModule={onOpenModule}
          onDataMutated={onDataMutated}
        />
      )}
    </div>
  );
};
