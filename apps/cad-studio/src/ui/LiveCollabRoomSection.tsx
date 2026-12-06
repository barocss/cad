import { useEffect, useRef, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { Input as TextInput } from '@/components/ui/input';
import {
  LiveCollabClient,
  type CollabCrdtOp,
  type CollabPeerPresence,
  type CollabReviewPin,
} from '../collab/liveCollabClient';

const PEER_COLORS = ['#38bdf8', '#4ade80', '#f59e0b', '#c084fc', '#fb7185'] as const;
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

export interface LiveCollabRoomSectionProps {
  readonly baseUrl: string;
  readonly roomId: string;
  readonly doc: StudioDoc;
  onApplyDoc(next: StudioDoc): void;
}

export function LiveCollabRoomSection({
  baseUrl,
  roomId,
  doc,
  onApplyDoc,
}: LiveCollabRoomSectionProps) {
  const [userName, setUserName] = useState('Alice');
  const [joined, setJoined] = useState(false);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('disconnected');
  const [peers, setPeers] = useState<readonly CollabPeerPresence[]>([]);
  const [ops, setOps] = useState<readonly CollabCrdtOp[]>([]);
  const [pins, setPins] = useState<readonly CollabReviewPin[]>([]);
  const [paramName, setParamName] = useState('H');
  const [paramValue, setParamValue] = useState('16');
  const [pinFace, setPinFace] = useState('n1.top');
  const [pinText, setPinText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const clientRef = useRef<LiveCollabClient | null>(null);
  const peerIdRef = useRef(`peer_${Math.random().toString(36).slice(2, 10)}`);
  const docRef = useRef(doc);
  docRef.current = doc;
  const onApplyDocRef = useRef(onApplyDoc);
  onApplyDocRef.current = onApplyDoc;

  useEffect(() => {
    return () => {
      clientRef.current?.disconnect();
      clientRef.current = null;
    };
  }, []);

  const joinRoom = () => {
    setError(null);
    const cleanName = userName.trim() || 'Engineer';
    const color = PEER_COLORS[cleanName.charCodeAt(0) % PEER_COLORS.length];
    const client = new LiveCollabClient({
      baseUrl,
      roomId,
      peerId: peerIdRef.current,
      userName: cleanName,
      color,
      workspace: 'Design',
      onStatusChange: setStatus,
      onSnapshot: snap => {
        setPeers(snap.peers);
        setOps(snap.ops);
        setPins(snap.pins);
        const paramEntries = Object.entries(snap.parameters);
        if (paramEntries.length > 0) {
          const nextParams = { ...docRef.current.parameters };
          let changed = false;
          for (const [k, entry] of paramEntries) {
            if (nextParams[k] !== entry.value) {
              nextParams[k] = entry.value;
              changed = true;
            }
          }
          if (changed) onApplyDocRef.current({ ...docRef.current, parameters: nextParams });
        }
      },
      onPresence: nextPeers => setPeers(nextPeers),
      onOp: ev => {
        setOps(prev => [...prev.slice(-19), ev.op]);
        if (ev.applied && ev.op.kind === 'set-parameter') {
          const cur = docRef.current;
          if (cur.parameters[ev.op.paramName] !== ev.op.value) {
            onApplyDocRef.current({
              ...cur,
              parameters: { ...cur.parameters, [ev.op.paramName]: ev.op.value },
            });
          }
        }
      },
      onPin: pin => setPins(prev => (prev.some(p => p.id === pin.id) ? prev : [...prev, pin])),
      onPinResolved: pin => setPins(prev => prev.map(p => (p.id === pin.id ? pin : p))),
    });
    clientRef.current = client;
    client.connect();
    setJoined(true);
  };

  const leaveRoom = () => {
    clientRef.current?.disconnect();
    clientRef.current = null;
    setJoined(false);
    setPeers([]);
  };

  return (
    <div
      className="mt-1.5 space-y-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)]/40 p-1.5 text-[11px]"
      data-live-collab-section="true"
      aria-label="Live multiplayer collaboration"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span className="font-medium uppercase tracking-wide text-[10px] text-muted-foreground">Live CRDT Room</span>
        <span
          className="font-mono"
          data-live-collab-status={status}
          style={{
            fontSize: 9.5,
            padding: '1px 6px',
            borderRadius: 99,
            whiteSpace: 'nowrap',
            background: status === 'connected' ? 'rgba(34,197,94,0.18)' : 'rgba(148,163,184,0.16)',
            color: status === 'connected' ? '#4ade80' : '#94a3b8',
          }}
        >
          {status === 'connected' ? `${peers.length} online` : status}
        </span>
      </div>

      {!joined ? (
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <TextInput
            aria-label="Collaborator display name"
            placeholder="Your name"
            value={userName}
            onChange={e => setUserName(e.target.value)}
            onKeyDown={stop}
          />
          <Button type="button" size="xs" variant="default" data-live-collab-join="true" onClick={joinRoom}>
            Join live
          </Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }} data-live-collab-peers="true">
              {peers.map(p => (
                <span
                  key={p.peerId}
                  className="font-mono"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 10,
                    padding: '1px 6px',
                    borderRadius: 99,
                    background: 'rgba(255,255,255,0.06)',
                    border: `1px solid ${p.color}`,
                  }}
                >
                  <span style={{ width: 6, height: 6, borderRadius: 99, background: p.color }} />
                  {p.userName}
                </span>
              ))}
            </div>
            <Button type="button" size="xs" variant="ghost" onClick={leaveRoom}>
              Leave
            </Button>
          </div>

          <form
            style={{ display: 'flex', gap: 4, alignItems: 'center' }}
            onSubmit={async e => {
              e.preventDefault();
              const num = Number(paramValue);
              if (!paramName.trim() || !Number.isFinite(num)) return;
              setError(null);
              try {
                await clientRef.current?.sendParamOp(paramName.trim(), num);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            <TextInput
              aria-label="CRDT parameter name"
              value={paramName}
              onChange={e => setParamName(e.target.value)}
              onKeyDown={stop}
              style={{ width: 54 }}
            />
            <TextInput
              aria-label="CRDT parameter value"
              value={paramValue}
              onChange={e => setParamValue(e.target.value)}
              onKeyDown={stop}
              style={{ width: 58 }}
            />
            <Button type="submit" size="xs" variant="secondary" data-live-collab-send-op="true">
              Sync Param
            </Button>
          </form>

          {ops.length > 0 && (
            <div className="space-y-0.5 text-[10px] font-mono text-muted-foreground" data-live-collab-ops="true">
              {ops.slice(-3).map(o => (
                <div key={o.opId}>
                  • {o.userName}: {o.paramName} = {o.value}
                </div>
              ))}
            </div>
          )}

          <form
            className="space-y-1"
            onSubmit={async e => {
              e.preventDefault();
              if (!pinText.trim()) return;
              setError(null);
              try {
                await clientRef.current?.createPin({
                  faceKey: pinFace.trim() || 'n1.top',
                  positionMM: [32, 16, 8],
                  text: pinText.trim(),
                });
                setPinText('');
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            <div style={{ display: 'flex', gap: 4 }}>
              <TextInput
                aria-label="Review pin face key"
                value={pinFace}
                onChange={e => setPinFace(e.target.value)}
                onKeyDown={stop}
                style={{ width: 72 }}
              />
              <TextInput
                aria-label="3D review pin comment"
                placeholder="Drop 3D review pin…"
                value={pinText}
                onChange={e => setPinText(e.target.value)}
                onKeyDown={stop}
              />
              <Button type="submit" size="xs" variant="outline" data-live-collab-add-pin="true">
                Pin
              </Button>
            </div>
          </form>

          {pins.length > 0 && (
            <div className="space-y-1" data-live-collab-pins="true">
              {pins.map(pin => (
                <div
                  key={pin.id}
                  style={{
                    padding: '4px 6px',
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    opacity: pin.resolved ? 0.65 : 1,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, fontSize: 10 }}>
                    <span className="font-mono" style={{ color: pin.authorColor }}>
                      @{pin.author} · {pin.faceKey}
                    </span>
                    {pin.resolved ? (
                      <span className="font-mono" style={{ color: '#4ade80' }}>Resolved</span>
                    ) : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        data-resolve-pin={pin.id}
                        onClick={() => { void clientRef.current?.resolvePin(pin.id); }}
                      >
                        Resolve
                      </Button>
                    )}
                  </div>
                  <div style={{ fontSize: 10.5, marginTop: 2 }}>{pin.text}</div>
                </div>
              ))}
            </div>
          )}

          {error && <div role="alert" className="text-[10px] text-red-400">{error}</div>}
        </div>
      )}
    </div>
  );
}
