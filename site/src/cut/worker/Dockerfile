# Donkey Cut cloud render worker. Build the bundle first (npm run worker:build),
# then build this image from site/:
#   docker build -f src/cut/worker/Dockerfile -t donkey-cut-worker .
#
# ffmpeg is built from the ffmpeg.org tarball that ffmpeg-release names and
# checksums, the file the Mac app's bundle reads too, so both render one
# release. GPL here: x264 and x265 are the worker's only encoders.
FROM node:24-trixie-slim AS ffmpeg
COPY src/cut/worker/ffmpeg-release /tmp/ffmpeg-release
RUN . /tmp/ffmpeg-release \
  && apt-get update \
  && apt-get install -y --no-install-recommends build-essential pkg-config nasm curl ca-certificates xz-utils \
       libx264-dev libx265-dev libvpx-dev libmp3lame-dev libopus-dev libdav1d-dev libass-dev libgnutls28-dev zlib1g-dev \
  && curl -fsSL --retry 5 --retry-all-errors -o /tmp/ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
  && echo "${FFMPEG_SHA256}  /tmp/ffmpeg.tar.xz" | sha256sum -c - \
  && mkdir /tmp/ffmpeg && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp/ffmpeg --strip-components=1 \
  && cd /tmp/ffmpeg \
  && ./configure --prefix=/opt/ffmpeg --enable-gpl --disable-doc --disable-static --enable-shared \
       --enable-libx264 --enable-libx265 --enable-libvpx --enable-libmp3lame --enable-libopus --enable-libdav1d \
       --enable-libass --enable-gnutls --extra-ldflags="-Wl,-rpath,/opt/ffmpeg/lib" \
  && make -j"$(nproc)" \
  && make install

FROM node:24-trixie-slim

# ffmpeg/ffprobe for the render pipeline, with the runtime halves of the
# libraries it was built against; python3 runs the yt-dlp zipapp, the release
# ytdlp-release names and checksums, and libasound2t64 is the ALSA library
# node-web-audio-api links.
COPY --from=ffmpeg /opt/ffmpeg /opt/ffmpeg
COPY src/cut/worker/ytdlp-release /tmp/ytdlp-release
RUN . /tmp/ytdlp-release \
  && ln -s /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe /usr/local/bin/ \
  && apt-get update \
  && apt-get install -y --no-install-recommends python3 ca-certificates curl \
       libx264-164 libx265-215 libvpx9 libmp3lame0 libopus0 libdav1d7 libass9 libgnutls30t64 zlib1g libasound2t64 \
  && curl -fsSL --retry 5 --retry-all-errors -o /usr/local/bin/yt-dlp \
       "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp" \
  && echo "${YTDLP_ZIPAPP_SHA256}  /usr/local/bin/yt-dlp" | sha256sum -c - \
  && chmod +x /usr/local/bin/yt-dlp \
  && apt-get purge -y curl \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

# Hold the image to what the pipeline actually calls. A build that walks
# ffmpeg backwards fails here, at image build, before it reaches an export.
RUN ffmpeg -hide_banner -h full 2>&1 | grep -q -- '-display_rotation' \
  || { echo "ffmpeg is too old: the export re-mux needs -display_rotation (6.0+)." >&2; exit 1; }

# The share ladder encodes every rung with libx264 and tunes it through
# -x264-params. A build without it (an LGPL ffmpeg) would fail per rung at
# encode time, so it fails here instead.
RUN ffmpeg -hide_banner -encoders 2>&1 | grep -q '\blibx264\b' \
  || { echo "ffmpeg has no libx264: the share HLS ladder cannot encode." >&2; exit 1; }
# HEVC exports a browser cannot encode itself land here; libx265 is their
# only encoder on this image.
RUN ffmpeg -hide_banner -encoders 2>&1 | grep -q '\blibx265\b' \
  || { echo "ffmpeg has no libx265: HEVC exports cannot encode." >&2; exit 1; }
# The color pipeline: every graded clip runs through lut3d in 16-bit RGB, and
# sharpen and clarity through gblur, guided and blend. A build missing one
# of them fails the graph at render time, so it fails here.
RUN for f in lut3d guided gblur blend split lutyuv; do \
      ffmpeg -hide_banner -filters 2>&1 | grep -q " $f " \
        || { echo "ffmpeg has no $f filter: the color pipeline cannot render." >&2; exit 1; }; \
    done
# Clarity's reduced copy comes back to the picture's size through scale's
# reference input (rw/rh), which ffmpeg gained in 7.1.
RUN ffmpeg -hide_banner -loglevel error -f lavfi -i color=s=8x8:d=0.1 -f lavfi -i color=s=4x4:d=0.1 \
      -filter_complex '[1:v][0:v]scale=rw:rh' -f null - \
  || { echo "ffmpeg's scale takes no reference input: the clarity pass cannot render." >&2; exit 1; }
# 10-bit input into libx265: the graded picture is sampled at 16 bits and
# handed to the encoder as 10-bit planes.
RUN ffmpeg -hide_banner -h encoder=libx265 2>&1 | grep -q 'yuv420p10le' \
  || { echo "libx265 takes no 10-bit input: HDR and 10-bit exports cannot encode." >&2; exit 1; }

WORKDIR /app
# The browser primitives a job draws and decodes with: the server canvas, the
# Node decoders behind mediabunny, and Web Audio. All native, so they are kept
# out of the bundle (worker:build marks them external) and installed for this
# platform here. mediabunny itself comes along because its server package
# registers into it — one registry instance, one copy.
# Each installs at the version the site's lockfile resolved, so the image runs
# what the site was built and tested with and a release published between two
# deploys never reaches it unseen (node-web-audio-api 2.3.0 began loading
# libdbus, which this image does not carry).
COPY package-lock.json /tmp/site-lock.json
RUN npm install --no-package-lock --omit=dev $(node -e " \
      const lock = require('/tmp/site-lock.json').packages; \
      const names = ['skia-canvas', 'mediabunny', '@mediabunny/server', 'node-web-audio-api']; \
      console.log(names.map((n) => n + '@' + lock['node_modules/' + n].version).join(' '))") \
  && rm /tmp/site-lock.json
# A headless job installs all three at once, so a native library missing from
# the image fails the build here.
RUN node -e "Promise.all([import('@mediabunny/server'), import('skia-canvas'), import('node-web-audio-api')]).catch((e) => { console.error(e.message); process.exit(1); })"
COPY dist/cut-worker/main.js ./main.js
# The faces the editor shows, staged as files the canvas loads at startup so a
# title renders in its own font. npm install stages them from the @fontsource
# packages (scripts/stage-cut-fonts.mjs), with the whole CJK faces skia draws.
COPY public/cut-fonts ./public/cut-fonts
COPY cut-fonts-headless ./cut-fonts-headless

ENV NODE_ENV=production
ENTRYPOINT ["node", "main.js"]
