import { classroomFrameRate, combineVideo } from "./combined-video.ts";
import { presenterQuestions } from "./presenter-questions.ts";
const params = new URLSearchParams(location.hash.slice(1));
const join = params.get("join");
const presenter = !join;
const endpoint = join
  ? "/api/join/" + encodeURIComponent(join)
  : "/api/classroom/" + encodeURIComponent(params.get("course") ?? "");
const status = document.querySelector<HTMLElement>("#status")!;
const player = document.querySelector("video")!;
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>("#" + id)!;
const start = button("start"),
  leave = button("leave"),
  mic = button("mic"),
  camera = button("camera"),
  screen = button("screen");
let pc: RTCPeerConnection | undefined;
let microphone: MediaStreamTrack | undefined,
  webcam: MediaStreamTrack | undefined,
  display: MediaStreamTrack | undefined,
  standby: MediaStreamTrack | undefined;
let combined: ReturnType<typeof combineVideo> | undefined;
if (presenter) presenterQuestions(params.get("course") ?? "");
let sender: RTCRtpSender | undefined;
let session: { session: string; ticket: string } | undefined;
start.textContent = presenter ? "Go live" : "Watch live";
status.textContent = presenter
  ? "Start with your microphone. You can then share slides and turn on your camera."
  : "Join the live course.";
player.muted = presenter;
async function signal(step: string, values = {}, keepalive = false) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "classroom", step, ...values }),
    keepalive,
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Could not connect.");
  return data;
}
function end() {
  if (presenter && session) void signal("end", session, true).catch(() => {});
  session = undefined;
  const previous = pc;
  pc = undefined;
  previous?.close();
  combined?.close();
  combined = undefined;
  for (const track of [microphone, webcam, display, standby]) track?.stop();
  microphone = webcam = display = standby = sender = undefined;
  player.srcObject = null;
  start.hidden = false;
  start.disabled = false;
  mic.hidden = camera.hidden = screen.hidden = leave.hidden = true;
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Connection failed.";
}
async function localDescription(
  peer: RTCPeerConnection,
  description: RTCSessionDescriptionInit,
) {
  await peer.setLocalDescription(description);
  if (peer.iceGatheringState !== "complete")
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => {
        if (peer.iceGatheringState === "complete") finish();
      };
      const timer = setTimeout(finish, 5000);
      peer.addEventListener("icegatheringstatechange", check);
      check();
    });
  return peer.localDescription!.sdp;
}
async function switchVideo() {
  const output = sender;
  if (!output || !standby) return;
  const next = display && webcam ? combineVideo(display, webcam) : undefined;
  const track = next?.track ?? display ?? webcam ?? standby;
  try {
    await next?.ready;
    if (sender !== output) {
      next?.close();
      return;
    }
    await output.replaceTrack(track);
    if (sender !== output) {
      next?.close();
      return;
    }
  } catch (error) {
    next?.close();
    throw error;
  }
  combined?.close();
  combined = next;
  player.srcObject = new MediaStream([track]);
  camera.textContent = webcam ? "Turn camera off" : "Turn camera on";
  screen.textContent = display ? "Stop sharing" : "Share screen";
}
async function toggleSource(isScreen: boolean) {
  screen.disabled = camera.disabled = true;
  const connection = pc;
  try {
    const old = isScreen ? display : webcam;
    const next = old
      ? undefined
      : (isScreen
          ? await navigator.mediaDevices.getDisplayMedia({
              video: {
                frameRate: { ideal: classroomFrameRate, max: classroomFrameRate },
              },
              audio: false,
            })
          : await navigator.mediaDevices.getUserMedia({
              video: {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: { ideal: classroomFrameRate, max: classroomFrameRate },
              },
              audio: false,
            })
        ).getVideoTracks()[0];
    if (!pc || pc !== connection) {
      next?.stop();
      return;
    }
    if (isScreen) display = next;
    else webcam = next;
    try {
      await switchVideo();
    } catch (error) {
      if (isScreen) display = old;
      else webcam = old;
      next?.stop();
      throw error;
    }
    old?.stop();
    if (next)
      next.onended = () => {
        if (next === display) display = undefined;
        if (next === webcam) webcam = undefined;
        void switchVideo().catch((error) => {
          status.textContent = errorMessage(error);
        });
      };
  } catch (error) {
    status.textContent = errorMessage(error);
  } finally {
    screen.disabled = !navigator.mediaDevices?.getDisplayMedia;
    camera.disabled = false;
  }
}
camera.onclick = () => void toggleSource(false);
screen.onclick = () => void toggleSource(true);
mic.onclick = () => {
  if (microphone) microphone.enabled = !microphone.enabled;
  mic.textContent = microphone?.enabled
    ? "Mute microphone"
    : "Unmute microphone";
};
start.onclick = async () => {
  start.disabled = true;
  status.textContent = "Connecting…";
  try {
    const peer = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
    });
    pc = peer;
    peer.onconnectionstatechange = () => {
      if (peer !== pc) return;
      if (peer.connectionState === "connected")
        status.textContent = presenter ? "You are live." : "Live course";
      if (peer.connectionState === "failed") {
        end();
        status.textContent = "Connection lost. Rejoin the course.";
      }
      if (peer.connectionState === "disconnected")
        status.textContent = "Connection interrupted. Reconnecting…";
    };
    if (presenter) {
      microphone = (
        await navigator.mediaDevices.getUserMedia({ audio: true })
      ).getAudioTracks()[0];
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext("2d")!;
      standby = canvas.captureStream(1).getVideoTracks()[0];
      ctx.fillStyle = "#142522";
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = "white";
      ctx.font = "48px system-ui";
      ctx.textAlign = "center";
      ctx.fillText("CNE live classroom", 640, 360);
      const audio = peer.addTransceiver(microphone, { direction: "sendonly" });
      const video = peer.addTransceiver(standby, {
        direction: "sendonly",
        sendEncodings: [{ maxBitrate: 1_800_000, maxFramerate: classroomFrameRate }],
      });
      sender = video.sender;
      const sdp = await localDescription(peer, await peer.createOffer());
      const data = await signal("publish", {
        sdp,
        audio: audio.mid,
        video: video.mid,
      });
      session = { session: data.session, ticket: data.ticket };
      await peer.setRemoteDescription(data.description);
      await switchVideo();
      mic.textContent = "Mute microphone";
      screen.disabled = !navigator.mediaDevices.getDisplayMedia;
      camera.hidden = screen.hidden = mic.hidden = false;
    } else {
      const media = new MediaStream();
      peer.ontrack = (event) => {
        media.addTrack(event.track);
        player.srcObject = media;
      };
      const data = await signal("watch");
      await peer.setRemoteDescription(data.description);
      const sdp = await localDescription(peer, await peer.createAnswer());
      await signal("answer", {
        session: data.session,
        ticket: data.ticket,
        sdp,
      });
      void player.play().catch(() => {
        status.textContent = "Press play to watch the course.";
      });
    }
    start.hidden = true;
    leave.hidden = false;
    leave.textContent = presenter ? "End broadcast" : "Leave";
  } catch (error) {
    end();
    status.textContent = errorMessage(error);
  }
};
leave.onclick = () => {
  end();
  status.textContent = "You left the classroom.";
};
window.addEventListener("pagehide", end);
export {};
