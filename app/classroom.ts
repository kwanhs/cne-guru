declare const RealtimeKitClient: {
  init(options: {
    authToken: string;
    defaults: { audio: boolean; video: boolean };
  }): Promise<{ leave(): Promise<void> }>;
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
      defaults: { audio: false, video: false },
    });
    const ui = Object.assign(document.createElement("rtk-meeting"), {
      meeting,
      showSetupScreen: true,
      mode: "fill",
    });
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
