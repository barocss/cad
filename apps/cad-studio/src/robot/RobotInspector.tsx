import { useRef } from 'react';
import { RobotWorkspacePanel } from './RobotWorkspacePanel';
import { convexHull } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { BASE } from '@barocss/cad-model/assembly/mates';
import { motionOf } from '@barocss/cad-model/robot/motion';
import { sweepLinks } from '@barocss/cad-model/robot/sweep';
import { sweepTimed, type TimedSweep } from '@barocss/cad-model/robot/ccd';
import { collectRobotPartMeshes, type EngineClient } from '../engine/client';
import { JointsPanelLive } from '../ui/JointsPanelLive';
import { draftPath, pathLimits, refuseMotionSweep, timedMotion, type LoopMotionContext } from '../state/motion';
import { poseKinematics, type useJoints } from '../state/useJoints';
import type { RobotExportController } from './useRobotExports';

export interface RobotInspectorChanges {
  canChangeDocument(): boolean;
  pushUndo(): void;
  setDoc(next: StudioDoc): boolean;
  setDirty(dirty: boolean): void;
}

export interface RobotInspectorProps {
  controller: RobotExportController;
  motion: ReturnType<typeof useJoints>;
  loopMotionContext?: LoopMotionContext;
  chosenMotion: { duration?: number; problem?: string };
  video: { busy: boolean; record(seconds: number, draw: (time: number) => void, name: string): Promise<void> };
  changes: RobotInspectorChanges;
  engine?: EngineClient;
}

/** Existing joints/motion inspector, using the assembly's robot export controller. */
export function RobotInspector({ controller, motion: joints, loopMotionContext, chosenMotion, video, changes, engine }: RobotInspectorProps) {
  const pathCheckReq = useRef(0);
  const { model: { doc, bodies, instanceBodies }, fileName, onNotice: setToast, jointTree, robotReady, linkInertias, jointMasses,
    reportMotionError, exportUrdfFile, exportMjcfFile, exportSdfFile, exportUsdFile } = controller;
  const { poseStore, jointInputStore, readJointInputs, setJointValues, jointPlaying, setJointPlaying, pathCheck, setPathCheck,
    jointWaypoints, setJointWaypoints, workspace, setWorkspace, motionTime, motion, motionPlaying, setMotionPlaying,
    motionLoop, setMotionLoop, motionSpeed, setMotionSpeed, playMotion, scrubMotion, stopMotion, motionChoice,
    setMotionChoice, freezeMotion, showMotionAt, motionContact, contactShown } = joints;
  const { busy: videoBusy, record: recordVideo } = video;
  const { canChangeDocument, pushUndo, setDoc, setDirty } = changes;
  if (!jointTree) return null;
  return <JointsPanelLive poseStore={poseStore} tree={jointTree} masses={jointMasses} instances={doc.instances ?? []}
        onValue={(k, v) => { stopMotion(); setJointPlaying(null); setJointValues(x => ({ ...x, [k]: v })); }} onHome={() => { stopMotion(); setJointPlaying(null); setJointValues({}); }} playing={jointPlaying} onPlay={k => { stopMotion(); setJointPlaying(k); }} links={linkInertias}
        motionState={{ time: motionTime, inputs: jointInputStore, context: loopMotionContext, motion, waypoints: jointWaypoints, playing: motionPlaying, loop: motionLoop, speed: motionSpeed,
          contact: contactShown && motionContact ? `Contact ${jointTree.links.find(x => x.id === motionContact.links[0])?.name ?? motionContact.links[0]} – ${jointTree.links.find(x => x.id === motionContact.links[1])?.name ?? motionContact.links[1]} at t ${motionContact.toi.toFixed(2)} s` : null,
          chosenDuration: chosenMotion.duration, chosenProblem: chosenMotion.problem,
          controls: { onPlay: playMotion, onPause: () => setMotionPlaying(false), onTime: scrubMotion, onLoop: setMotionLoop, onSpeed: setMotionSpeed,
            onExportVideo: () => { const m = freezeMotion(); if (!m) return; setMotionPlaying(false); void recordVideo(m.duration, t => showMotionAt(m, t), `${fileName}-${motionChoice ?? 'motion'}.webm`); }, exporting: videoBusy,
            saved: (doc.robot?.motions ?? []).map(m => m.name), choice: motionChoice, onChoose: setMotionChoice,
            // (The draft kept in the document: replacing one of the same name; an undo step, the file dirty.)
            onSave: name => {
              let path; try {
                const draft = draftPath(jointTree, jointWaypoints, readJointInputs());
                if (jointTree.loops.length) timedMotion(draft, loopMotionContext);
                path = motionOf(jointTree, draft);
              } catch (e) { setToast({ title: 'Could not save the motion', hint: e instanceof Error ? e.message : String(e), detail: '' }); return; }
              if (!canChangeDocument()) return;
              const robot = { ...(doc.robot ?? { version: 1 as const }) };
              robot.motions = [...(robot.motions ?? []).filter(m => m.name !== name), { name, path }];
              pushUndo(); if (!setDoc({ ...doc, robot })) return; setDirty(true); setMotionChoice(name);
            } } }}
        onExportUrdf={exportUrdfFile}
        waypoints={jointWaypoints.length} onAddWaypoint={() => {
          const v = readJointInputs();
          try {
            if (jointTree.loops.length) timedMotion(draftPath(jointTree, jointWaypoints, v), loopMotionContext);
            const fk = jointTree.loops.length ? null : poseKinematics(jointTree, v);
            setJointWaypoints(w => [...w, { ...(fk?.values ?? v) }]);
          } catch (error) { reportMotionError(error); }
        }} onClearWaypoints={() => { setJointWaypoints([]); setPathCheck(null); }}
        workspacePanel={<RobotWorkspacePanel tree={jointTree} readBodies={p => p === BASE ? bodies : instanceBodies.get(p)?.bodies}
          ready={robotReady} workspace={workspace} onChange={setWorkspace} fileName={fileName} onNotice={setToast} engine={engine} />}
        path={pathCheck} ready={robotReady}
        onCheckPath={() => {
          try { refuseMotionSweep(jointTree); }
          catch (error) { setToast({ title: 'Path check refused', hint: error instanceof Error ? error.message : String(error), detail: '' }); return; }
          const { limits, assumed } = pathLimits(jointTree);
          const path = { waypoints: [{}, ...jointWaypoints, poseStore.get()], profile: 'trapezoid' as const, limits };
          const formatSweep = (r: TimedSweep) => {
            const name = (l: string) => jointTree.links.find(x => x.id === l)?.name ?? l, total = r.segments.reduce((t, g) => t + g.duration, 0), n = r.segments.length;
            const note = assumed.length ? `; no velocity limit on ${assumed.join(', ')}: 1 rad/s (100 mm/s) taken` : '';
            setPathCheck(r.exhausted ? { contact: false, uncertified: true, text: `Not certified: the sweep ran out of its sample budget at t ${r.exhausted.t.toFixed(3)} s${n > 1 ? ` (segment ${r.exhausted.segment + 1} of ${n})` : ''}, least clearance ${r.minClearance ? `${r.minClearance.mm.toFixed(2)} mm` : 'none met'} (${r.samples} steps${note}); the path is neither clear nor in contact` }
              : r.toi !== undefined ? { contact: true, text: `Contact ${name(r.links![0])} – ${name(r.links![1])} at ${(total > 0 ? r.toi / total * 100 : 0).toFixed(1)} % of the move, t ${r.toi.toFixed(3)} s${n > 1 ? ` (segment ${r.segment! + 1} of ${n})` : ''} (${r.samples} steps${note})` }
              : { contact: false, text: `Clear: the whole move certified, ${total.toFixed(3)} s${n > 1 ? ` over ${n} segments` : ''} (${r.samples} steps${note})${r.minClearance ? `; least clearance ${r.minClearance.mm.toFixed(2)} mm at t ${r.minClearance.t.toFixed(3)} s, ${name(r.minClearance.links[0])} – ${name(r.minClearance.links[1])}` : ''}` });
          };
          if (engine) {
            const reqId = ++pathCheckReq.current;
            const partMeshes = collectRobotPartMeshes(jointTree, p => p === BASE ? bodies : instanceBodies.get(p)?.bodies);
            void engine.robotSweep({ tree: jointTree, partMeshes, path }).then(reply => {
              if (pathCheckReq.current !== reqId) return;
              if ('error' in reply) {
                if (reply.error !== 'stopped') setToast({ title: 'Path check refused', hint: reply.error, detail: '' });
                return;
              }
              formatSweep(reply.sweep);
            });
            return;
          }
          // Fallback when no worker engine is passed (e.g. isolated component unit tests).
          const links = sweepLinks(jointTree, p => p === BASE ? bodies : instanceBodies.get(p)?.bodies, pts => convexHull(pts).positions);
          formatSweep(sweepTimed(jointTree, links, path));
        }}
        onExportMjcf={exportMjcfFile}
        onExportSdf={exportSdfFile}
        onExportUsd={exportUsdFile}
        onBase={b => { if (!canChangeDocument()) return; const robot = { ...(doc.robot ?? { version: 1 as const }) }; if (b === BASE) delete robot.base; else robot.base = b; pushUndo(); if (!setDoc({ ...doc, robot })) return; setDirty(true); }} />;
}
