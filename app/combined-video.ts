export const classroomFrameRate = 24;

type FrameProcessor = new (options: {
  track: MediaStreamTrack;
  maxBufferSize: number;
}) => { readable: ReadableStream<VideoFrame> };

// Chromium exposes this API on Window. Other browsers use video elements.
const FrameProcessor = (window as Window & {
  MediaStreamTrackProcessor?: FrameProcessor;
}).MediaStreamTrackProcessor;

// One SFU publication keeps the presenter and the slides in sync for late joiners.
export function combineVideo(
  screen: MediaStreamTrack,
  camera: MediaStreamTrack,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d", { alpha: false })!;
  context.fillStyle = "#101917";
  context.fillRect(0, 0, 1280, 720);
  const slidesArea = [0, 1024, 720, 0] as const;
  const cameraArea = [1032, 248, 200, 260] as const;
  function fit(
    frame: VideoFrame | HTMLVideoElement,
    left: number,
    width: number,
    height: number,
    top: number,
  ) {
    const [frameWidth, frameHeight] =
      frame instanceof HTMLVideoElement
        ? [frame.videoWidth, frame.videoHeight]
        : [frame.displayWidth, frame.displayHeight];
    if (!frameWidth || !frameHeight) return;
    const scale = Math.min(width / frameWidth, height / frameHeight);
    const w = frameWidth * scale;
    const h = frameHeight * scale;
    context.fillRect(left, top, width, height);
    context.drawImage(
      frame,
      left + (width - w) / 2,
      top + (height - h) / 2,
      w,
      h,
    );
  }

  const track = canvas.captureStream(classroomFrameRate).getVideoTracks()[0];
  if (FrameProcessor) {
    const readers = [screen, camera].map((track) =>
      new FrameProcessor({ track, maxBufferSize: 1 }).readable.getReader(),
    );
    async function read(index: number) {
      const { done, value } = await readers[index].read();
      if (done) return false;
      try {
        const [left, width, height, top] = index === 0 ? slidesArea : cameraArea;
        fit(value, left, width, height, top);
      } finally {
        value.close();
      }
      return true;
    }
    async function pump(index: number) {
      while (await read(index)) {}
    }
    return {
      track,
      ready: Promise.all([read(0), read(1)]).then((started) => {
        if (!started.every(Boolean))
          throw Error("A video source ended before it could be shared.");
        // Compose on new media frames so page timer throttling can't stall the feed.
        for (const index of [0, 1]) void pump(index).catch(() => {});
      }),
      close() {
        track.stop();
        for (const reader of readers) void reader.cancel().catch(() => {});
      },
    };
  }

  function input(track: MediaStreamTrack) {
    const video = document.createElement("video");
    video.muted = video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    return video;
  }
  const slides = input(screen);
  const face = input(camera);
  const timer = window.setInterval(() => {
    if (slides.readyState < 2 || face.readyState < 2) return;
    fit(slides, ...slidesArea);
    fit(face, ...cameraArea);
  }, 1000 / classroomFrameRate);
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
