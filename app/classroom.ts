interface LocalMedia {
  roomJoined: boolean;
  videoEnabled: boolean;
  screenShareEnabled: boolean;
  enableVideo(): Promise<void>;
  disableVideo(): Promise<void>;
  enableScreenShare(): Promise<void>;
  disableScreenShare(): Promise<void>;
  on(event: string, listener: () => void): void;
}

function presenterControls(self: LocalMedia) {
  const bar = document.querySelector("nav")!;
  const camera = document.querySelector<HTMLButtonElement>("#camera")!;
  const screen = document.querySelector<HTMLButtonElement>("#screen")!;
  const message = document.getElementById("mediaMessage")!;
  const supportsShare =
    typeof navigator.mediaDevices?.getDisplayMedia === "function";
  function sync() {
    bar.hidden = !self.roomJoined;
    camera.textContent = self.videoEnabled
      ? "Turn camera off"
      : "Turn camera on";
    screen.textContent = self.screenShareEnabled
      ? "Stop sharing"
      : "Share screen";
    if (!supportsShare) {
      screen.disabled = true;
      message.textContent =
        "To share slides, open the presenter classroom in a desktop browser that supports screen sharing.";
    }
  }
  async function toggle(
    button: HTMLButtonElement,
    action: () => Promise<void>,
    hint: string,
  ) {
    button.disabled = true;
    message.textContent = "";
    try {
      await action();
    } catch (error) {
      message.textContent =
        hint + (error instanceof Error ? " " + error.message : "");
    } finally {
      button.disabled = false;
      sync();
    }
  }
  camera.onclick = () =>
    toggle(
      camera,
      () => (self.videoEnabled ? self.disableVideo() : self.enableVideo()),
      "Check camera access in your browser and device settings.",
    );
  screen.onclick = () =>
    toggle(
      screen,
      async () => {
        if (self.screenShareEnabled) return self.disableScreenShare();
        await self.enableScreenShare();
        if (!self.screenShareEnabled)
          throw Error(
            "RealtimeKit did not start publishing. Try sharing again.",
          );
      },
      "Select a tab, window or screen in the browser picker and allow sharing.",
    );
  for (const event of [
    "roomJoined",
    "roomLeft",
    "videoUpdate",
    "screenShareUpdate",
  ])
    self.on(event, sync);
  sync();
}
interface RemoteParticipant {
  screenShareEnabled: boolean;
  screenShareTracks?: { video?: MediaStreamTrack };
}
interface JoinedParticipants {
  toArray(): RemoteParticipant[];
  on(event: string, listener: () => void): void;
}

// Reconcile from current participants so joining during an existing share works too.
function displayRemoteScreen(self: LocalMedia, joined: JoinedParticipants) {
  const video = document.querySelector<HTMLVideoElement>("#sharedScreen")!;
  let current: MediaStreamTrack | undefined;
  function sync() {
    const track = self.roomJoined
      ? joined
          .toArray()
          .filter((peer) => peer.screenShareEnabled)
          .map((peer) => peer.screenShareTracks?.video)
          .find((track) => track?.readyState === "live")
      : undefined;
    if (current === track) return;
    current?.removeEventListener("ended", sync);
    current = track;
    current?.addEventListener("ended", sync);
    video.srcObject = track ? new MediaStream([track]) : null;
    video.hidden = !track;
  }
  for (const event of [
    "screenShareUpdate",
    "participantJoined",
    "participantLeft",
    "participantsCleared",
    "participantsUpdate",
  ])
    joined.on(event, sync);
  self.on("roomJoined", sync);
  self.on("roomLeft", () => {
    current?.removeEventListener("ended", sync);
    current = undefined;
    video.srcObject = null;
    video.hidden = true;
  });
  sync();
}
declare const RealtimeKitClient: {
  init(options: {
    authToken: string;
    defaults: { audio: boolean; video: boolean };
  }): Promise<{
    self: LocalMedia;
    participants: { joined: JoinedParticipants };
    leave(): Promise<void>;
  }>;
};
async function openRoom() {
  const status = document.getElementById("status")!;
  const params = new URLSearchParams(location.hash.slice(1));
  const learner = params.get("join");
  const endpoint = learner
    ? "/api/join/" + encodeURIComponent(learner)
    : "/api/classroom/" + encodeURIComponent(params.get("course") ?? "");
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "classroom" }),
    });
    const data = await response.json();
    if (!response.ok)
      throw Error(data.error || "The classroom could not be opened.");
    await Promise.race([
      customElements.whenDefined("rtk-meeting"),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(Error("The video controls could not load.")),
          15000,
        ),
      ),
    ]);
    const meeting = await RealtimeKitClient.init({
      authToken: data.token,
      defaults: { audio: false, video: !learner },
    });
    const ui = Object.assign(document.createElement("rtk-meeting"), {
      meeting,
      showSetupScreen: true,
      mode: "fill",
    });
    if (learner) displayRemoteScreen(meeting.self, meeting.participants.joined);
    else presenterControls(meeting.self);
    status.replaceWith(ui);
    window.addEventListener(
      "pagehide",
      () => void meeting.leave().catch(() => {}),
      { once: true },
    );
  } catch (error) {
    status.textContent =
      error instanceof Error
        ? error.message
        : "The classroom could not be opened.";
    const retry = document.createElement("button");
    retry.textContent = "Try again";
    retry.onclick = () => location.reload();
    status.append(" ", retry);
  }
}
void openRoom();
