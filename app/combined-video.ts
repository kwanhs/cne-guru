// One SFU publication keeps the presenter and the slides in sync for late joiners.
export function combineVideo(
  screen: MediaStreamTrack,
  camera: MediaStreamTrack,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d")!;
  function input(track: MediaStreamTrack) {
    const video = document.createElement("video");
    video.muted = video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    return video;
  }
  const slides = input(screen),
    face = input(camera);
  function fit(
    video: HTMLVideoElement,
    left: number,
    width: number,
    height: number,
    top: number,
  ) {
    if (!video.videoWidth || video.readyState < 2) return;
    const scale = Math.min(
      width / video.videoWidth,
      height / video.videoHeight,
    );
    const w = video.videoWidth * scale,
      h = video.videoHeight * scale;
    context.drawImage(
      video,
      left + (width - w) / 2,
      top + (height - h) / 2,
      w,
      h,
    );
  }
  function draw() {
    context.fillStyle = "#101917";
    context.fillRect(0, 0, 1280, 720);
    fit(slides, 0, 1024, 720, 0);
    fit(face, 1032, 248, 200, 260);
  }
  const track = canvas.captureStream(15).getVideoTracks()[0];
  const timer = window.setInterval(draw, 1000 / 15);
  return {
    track,
    ready: Promise.all([slides.play(), face.play()]),
    close() {
      clearInterval(timer);
      track.stop();
      slides.srcObject = face.srcObject = null;
    },
  };
}
