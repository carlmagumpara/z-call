import 'webrtc-adapter';
import { useState, useEffect, useRef } from 'react';
import { IoCopyOutline, IoCheckmarkOutline, IoPeopleOutline, IoChatbubbleOutline } from 'react-icons/io5';
import { socket } from '@/shared/socket';
import { iceConfig } from './config';
import { useChat } from '@/hooks/use-chat';
import Video from './components/video';
import SingleVideo from './components/single-video';
import VideoControls from './components/video-controls';
import ChatPanel from './components/chat';
import { useRoom } from './room-context';
import { useVideoCall } from './video-call-context';

function Call() {
  const socket_id = socket.id;
  const { roomId, users } = useRoom();
  const { unreadCount } = useChat();
  const {
    pc,
    local_stream,
    local_stream_ref,
    video_enabled,
    audio_enabled,
    screen_sharing,
    layout,
    initializeLocalStream,
    setLayout,
    media_status,
    setMediaStatus
  } = useVideoCall();
  const pendingCandidates = useRef({});
  // Per-peer perfect-negotiation flags (glare / ignored offers).
  const negotiationRef = useRef({});
  const reconnectingRef = useRef({});
  const selectedRef = useRef(null);
  const selectedTrackRef = useRef(null);
  const [selected, setSelected] = useState(null);
  const [copied, setCopied] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [streamsVersion, setStreamsVersion] = useState(0);
  selectedRef.current = selected;

  useEffect(() => {
    // The pre-join screen may have already acquired the camera/mic.
    if (!local_stream) initializeLocalStream();
  }, []);

  const play = el => el?.play?.().catch(() => {});

  const updateRemoteStreams = (peerId, remoteStream) => {
    if (!remoteStream) return;
    const videoTrack = remoteStream.getVideoTracks()[0];
    const audioTrack = remoteStream.getAudioTracks()[0];
    const remoteVideoEl = document.getElementById(`remote-video-${peerId}`);
    const remoteAudioEl = document.getElementById(`remote-audio-${peerId}`);

    if (remoteVideoEl && videoTrack && remoteVideoEl.srcObject?.getVideoTracks?.()[0] !== videoTrack) {
      remoteVideoEl.srcObject = new MediaStream([videoTrack]);
      play(remoteVideoEl);
    }
    if (remoteAudioEl && audioTrack && remoteAudioEl.srcObject?.getAudioTracks?.()[0] !== audioTrack) {
      remoteAudioEl.srcObject = new MediaStream([audioTrack]);
      play(remoteAudioEl);
    }
  };

  // Re-attach streams whenever the tiles are re-rendered or a track arrives.
  // Without this, a <video> that mounts after ontrack can stay black.
  useEffect(() => {
    const localVideoEl = document.getElementById("local");
    if (localVideoEl && local_stream && localVideoEl.srcObject !== local_stream) {
      localVideoEl.srcObject = local_stream;
      play(localVideoEl);
    }

    const selectedVideoEl = document.getElementById('selected');
    if (selectedVideoEl) {
      const focusedId = selectedRef.current;
      const selectedId = users.some(user => user.socket_id === focusedId) ? focusedId : null;
      if (!selectedId) {
        // No peer focused: speaker view shows your own camera.
        if (local_stream && selectedVideoEl.srcObject !== local_stream) {
          selectedVideoEl.srcObject = local_stream;
          play(selectedVideoEl);
        }
        selectedTrackRef.current = null;
      } else {
        const remoteStream = pc.current[selectedId]?.remoteStream;
        const track = remoteStream?.getVideoTracks?.()[0] || null;
        if (track !== selectedTrackRef.current) {
          selectedTrackRef.current = track;
          selectedVideoEl.srcObject = track ? new MediaStream([track]) : null;
          play(selectedVideoEl);
        }
      }
    }

    Object.keys(pc.current || {}).forEach(peerId => {
      const remoteStream = pc.current[peerId].remoteStream;
      updateRemoteStreams(peerId, remoteStream);
    });
  }, [local_stream, layout, users, selected, streamsVersion]);

  useEffect(() => {
    const myId = () => socket.id;
    // A pair always has opposite roles, so on offer glare one side yields.
    const isPolite = peerId => Boolean(myId()) && myId() > peerId;
    const stateFor = peerId =>
      negotiationRef.current[peerId] || (negotiationRef.current[peerId] = {});

    const onTrack = (event, peerId) => {
      console.log('new track added: ', peerId);
      const remoteStream = event.streams[0];
      pc.current[peerId].remoteStream = remoteStream;
      updateRemoteStreams(peerId, remoteStream);
      setStreamsVersion(version => version + 1);
    };

    const onIceCandidate = (event, peerId) => {
      if (event.candidate) {
        socket.emit("ice-candidate", {
          to: peerId,
          candidate: event.candidate
        });
      }
    };

    // Make sure every peer connection carries the current camera/mic tracks.
    // A connection created before getUserMedia resolves would otherwise have
    // no video sender at all, which shows up as a black tile on the other end.
    const syncLocalTracks = conn => {
      const stream = local_stream_ref.current;
      if (!stream || conn.signalingState === 'closed') return;

      const senders = conn.getSenders();
      ['audio', 'video'].forEach(kind => {
        const track = stream.getTracks().find(item => item.kind === kind);
        if (!track) return;

        const sender = senders.find(item => item.track?.kind === kind);
        if (sender) {
          if (sender.track !== track) sender.replaceTrack(track);
        } else {
          // addTrack schedules `negotiationneeded`, which sends an offer.
          conn.addTrack(track, stream);
        }
      });
    };

    const flushCandidates = async peerId => {
      const conn = pc.current[peerId];
      const queued = pendingCandidates.current[peerId] || [];
      delete pendingCandidates.current[peerId];

      for (const candidate of queued) {
        try {
          await conn?.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.error("Error adding queued ICE candidate", err);
        }
      }
    };

    const ensurePeerConnection = peerId => {
      const existing = pc.current[peerId];
      if (existing && existing.signalingState !== 'closed') {
        syncLocalTracks(existing);
        return existing;
      }
      if (existing) {
        existing.close();
        delete pc.current[peerId];
      }

      const conn = new RTCPeerConnection(iceConfig);
      pc.current[peerId] = conn;

      // Implicit createOffer: if both peers negotiate at once the glare-safe
      // handlers below resolve it instead of leaving both without an answer.
      conn.onnegotiationneeded = async () => {
        const state = stateFor(peerId);
        try {
          state.makingOffer = true;
          await conn.setLocalDescription();
          socket.emit("offer", { to: peerId, sdp: conn.localDescription });
        } catch (err) {
          console.error("Error creating offer for", peerId, err);
        } finally {
          state.makingOffer = false;
        }
      };

      conn.ontrack = event => onTrack(event, peerId);
      conn.onicecandidate = event => onIceCandidate(event, peerId);
      conn.oniceconnectionstatechange = () => onIceConnectionStateChange(conn, peerId);

      syncLocalTracks(conn);
      return conn;
    };

    const rebuildPeerConnection = peerId => {
      console.log('rebuildPeerConnection', peerId);
      const conn = pc.current[peerId];
      if (conn) {
        conn.onnegotiationneeded = null;
        conn.ontrack = null;
        conn.onicecandidate = null;
        conn.oniceconnectionstatechange = null;
        conn.close();
        delete pc.current[peerId];
      }
      delete pendingCandidates.current[peerId];
      delete negotiationRef.current[peerId];
      ensurePeerConnection(peerId);
    };

    const stopReconnect = peerId => {
      delete reconnectingRef.current[peerId];
    };

    const attemptReconnect = (peerId, retries = 5, delay = 2000) => {
      if (reconnectingRef.current[peerId]) return;
      reconnectingRef.current[peerId] = true;
      console.log(`Attempting reconnect to ${peerId}, retries left: ${retries}`);
      const conn = pc.current[peerId];

      if (!conn || conn.signalingState === 'closed' ||
          conn.iceConnectionState === 'failed') {
        stopReconnect(peerId);
        return rebuildPeerConnection(peerId);
      }
      if (retries <= 0) {
        stopReconnect(peerId);
        return rebuildPeerConnection(peerId);
      }

      try {
        // Triggers negotiationneeded, so the restart travels through the same
        // glare-safe offer/answer path as the first connection.
        conn.restartIce();
        setTimeout(() => {
          const current = pc.current[peerId];
          // Stop as soon as ICE recovers; no need to keep restarting it.
          if (!current || ['new', 'checking', 'connected', 'completed']
            .includes(current.iceConnectionState)) {
            return stopReconnect(peerId);
          }
          stopReconnect(peerId);
          attemptReconnect(peerId, retries - 1, delay);
        }, delay);
      } catch (err) {
        stopReconnect(peerId);
        console.error("ICE restart failed, rebuilding connection", err);
        rebuildPeerConnection(peerId);
      }
    };

    const onIceConnectionStateChange = (newPc, peerId) => {
      console.log("ICE state:", newPc.iceConnectionState);
      if (newPc.iceConnectionState === "connected" ||
          newPc.iceConnectionState === "completed") {
        stopReconnect(peerId);
      }
      if (newPc.iceConnectionState === "failed" ||
          newPc.iceConnectionState === "disconnected") {
        console.warn("Connection failed with", peerId);
        attemptReconnect(peerId);
      }
    };

    const handleOffer = async ({ from, sdp }) => {
      console.log('handleOffer', from);
      // Create the connection here too: an offer can arrive before the users
      // effect had a chance to set one up.
      const conn = ensurePeerConnection(from);
      const description = new RTCSessionDescription(sdp);
      const state = stateFor(from);
      const readyForOffer =
        !state.makingOffer &&
        (conn.signalingState === 'stable' || state.settingRemoteAnswer);
      const offerCollision = description.type === 'offer' && !readyForOffer;

      state.ignoreOffer = !isPolite(from) && offerCollision;
      if (state.ignoreOffer) {
        // Candidates belonging to an ignored offer must be ignored as well.
        delete pendingCandidates.current[from];
        return;
      }

      try {
        state.settingRemoteAnswer = description.type === 'answer';
        await conn.setRemoteDescription(description);
        state.settingRemoteAnswer = false;
        await flushCandidates(from);
        await conn.setLocalDescription(); // implicit answer for an offer
        socket.emit("answer", { to: from, sdp: conn.localDescription });
      } catch (err) {
        state.settingRemoteAnswer = false;
        console.error("Error handling offer from", from, err);
      }
    };

    const handleAnswer = async ({ from, sdp }) => {
      console.log('handleAnswer', from);
      const conn = pc.current[from];
      if (!conn) {
        console.warn("No peer connection for answer from", from);
        return;
      }
      const state = stateFor(from);
      try {
        state.settingRemoteAnswer = true;
        await conn.setRemoteDescription(new RTCSessionDescription(sdp));
        state.settingRemoteAnswer = false;
        await flushCandidates(from);
        console.log("Remote answer set for:", from);
      } catch (err) {
        state.settingRemoteAnswer = false;
        console.error("Failed to set remote answer from", from, err);
      }
    };

    const handleIceCandidate = async ({ from, candidate }) => {
      console.log('handleIceCandidate', from);
      const state = stateFor(from);
      if (state.ignoreOffer) return;

      const conn = pc.current[from];
      if (!conn || !conn.remoteDescription) {
        if (!pendingCandidates.current[from]) pendingCandidates.current[from] = [];
        pendingCandidates.current[from].push(candidate);
        console.log("Queued ICE candidate from:", from);
        return;
      }

      try {
        await conn.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        if (!state.ignoreOffer) console.error("Error adding ICE candidate", err);
      }
    };

    const handleMediaStatus = ({ socket_id, data }) => {
      console.log('handleMediaStatus', data);
      setMediaStatus(prevState => ({
        ...prevState,
        [socket_id]: data
      }));
    };

    let connectTimer;
    if (local_stream && users.length > 1) {
      // The new peer needs a moment to mount its call screen and register the
      // signalling listeners before an offer arrives.
      connectTimer = setTimeout(() => {
        users
          .filter(item => item.socket_id && item.socket_id !== myId())
          .forEach(item => ensurePeerConnection(item.socket_id));
      }, 500);
    }

    socket.on("offer", handleOffer);
    socket.on("answer", handleAnswer);
    socket.on("ice-candidate", handleIceCandidate);
    socket.on("media-status", handleMediaStatus);

    return () => {
      clearTimeout(connectTimer);
      socket.off("offer", handleOffer);
      socket.off("answer", handleAnswer);
      socket.off("ice-candidate", handleIceCandidate);
      socket.off("media-status", handleMediaStatus);
    };
  }, [users, local_stream, local_stream_ref, setMediaStatus]);

  useEffect(() => {
    Object.keys(pc.current || {}).forEach(peerId => {
      const user = users.find(item => item.socket_id === peerId);
      if (!user) {
        console.log('Peer removed: ', peerId);
        pc.current[peerId].close();
        delete pc.current[peerId];
        delete pendingCandidates.current[peerId];
        delete negotiationRef.current[peerId];
        delete reconnectingRef.current[peerId];
      }
    });
  }, [users]);

  useEffect(() => {
    console.log('Send media status...');
    socket.emit("media-status", {
      room_id: roomId,
      data: {
        screen_sharing,
        // While sharing, the live screen track replaces the camera track.
        video: video_enabled || screen_sharing,
        audio: audio_enabled || false,
      }
    });
  }, [video_enabled, audio_enabled, screen_sharing]);

  const getVideos = () => {
    const defaultMedia = {
      screen_sharing: false,
      audio: false,
      video: false
    };

    return users
    .map(item => ({
      id: item.socket_id,
      myself: item.socket_id === socket_id,
      user: item,
      media: media_status[item.socket_id] || defaultMedia,
    }));
  };

  const renderSingleVideo = () => {
    const defaultMedia = { screen_sharing: false, audio: false, video: false };
    const localVideo = getVideos().find(item => item.myself) || {
      id: socket_id,
      myself: true,
      user: { username: 'You' },
      media: defaultMedia,
    };
    const singleVideo = getVideos().find(item => item.id === selected);

    return (
      <SingleVideo
        selected={(selected && singleVideo) ? singleVideo : localVideo}
      />
    );
  };

  const onVideoSelect = item => {
    setLayout('single-grid');
    setSelected(item);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex h-dvh min-h-page flex-col gap-3 bg-call-bg p-3 font-sans text-ink max-[760px]:min-h-0 max-[760px]:gap-2 max-[760px]:p-2">
      <header className="flex min-h-topbar shrink-0 items-center justify-between gap-3 rounded-2xl border border-stroke bg-surface px-4 py-2.5 backdrop-blur-14 max-[760px]:min-h-topbar-sm max-[760px]:px-3 max-[760px]:py-2">
        <div className="flex min-w-0 items-center gap-3">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-success shadow-dot" />
          <div className="flex min-w-0 flex-col">
            <span className="text-11 uppercase tracking-[0.08em] text-muted">Room</span>
            <span className="max-w-[min(52vw,420px)] truncate whitespace-nowrap text-sm font-semibold">{roomId}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-13 text-muted [&>svg]:text-[1.1rem] max-[760px]:hidden">
            <IoPeopleOutline />
            {users.length} {users.length === 1 ? 'person' : 'people'}
          </span>
          <button
            type="button"
            className="relative inline-flex min-h-copy cursor-pointer items-center gap-2 rounded-10 border border-stroke bg-surface-strong px-[14px] text-13 font-medium text-ink transition-colors duration-200 hover:border-accent-hover-border hover:bg-accent-hover-bg max-[420px]:px-[11px]"
            onClick={() => setChatOpen(true)}
            aria-label={unreadCount ? `Open chat, ${unreadCount} unread` : 'Open chat'}
          >
            <IoChatbubbleOutline />
            <span className="max-[420px]:hidden">Chat</span>
            {unreadCount > 0 && (
              <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-10 font-semibold text-white">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className="inline-flex min-h-copy cursor-pointer items-center gap-2 rounded-10 border border-stroke bg-surface-strong px-[14px] text-13 font-medium text-ink transition-colors duration-200 hover:border-accent-hover-border hover:bg-accent-hover-bg max-[420px]:px-[11px]"
            onClick={copyLink}
          >
            {copied ? <IoCheckmarkOutline /> : <IoCopyOutline />}
            <span className="max-[420px]:hidden">{copied ? 'Copied!' : 'Copy link'}</span>
          </button>
        </div>
      </header>

      <div className={`flex min-h-0 flex-1 ${layout === 'grid' ? '' : 'flex-col gap-3'}`}>
        {layout === 'grid' ? (
          <div className="grid h-full w-full grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] auto-rows-min content-center gap-3 overflow-y-auto p-0.5 [scrollbar-width:thin] max-[760px]:grid-cols-1 max-[760px]:content-start">
            {getVideos().map(item => (
              <Video
                key={item.id}
                onVideoSelect={onVideoSelect}
                {...item}
              />
            ))}
          </div>
        ) : (
          <>
            <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-18 border border-stroke bg-void">
              {renderSingleVideo()}
            </div>
            <div className="flex max-w-full shrink-0 gap-2.5 overflow-x-auto overflow-y-hidden px-0.5 pb-2 pt-0.5 [-webkit-overflow-scrolling:touch] [scrollbar-width:thin] [&>div]:basis-[190px] [&>div]:shrink-0 max-[760px]:[&>div]:basis-[140px]">
              {getVideos().map(item => (
                <Video
                  key={item.id}
                  onVideoSelect={onVideoSelect}
                  {...item}
                />
              ))}
            </div>
          </>
        )}
      </div>

      <div className="flex shrink-0 justify-center rounded-2xl border border-stroke bg-surface p-2 backdrop-blur-14">
        <VideoControls />
      </div>

      <ChatPanel open={chatOpen} onClose={() => setChatOpen(false)} />
    </div>
  );
}

export default Call;
