# syntax=docker/dockerfile:1.7
# Pinned base. Rebuild with:
#   docker build --platform linux/amd64 -t sentra-fidelity-v2:1 -f docker/Dockerfile .   (context: sentra-fidelity/)
# Every capture in this analysis ran in this image (linux/amd64 under emulation on the Mac host).
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

ENV DEBIAN_FRONTEND=noninteractive
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# contrib is required for ttf-mscorefonts-installer.
RUN sed -i 's/^Components: main.*/Components: main contrib/' /etc/apt/sources.list.d/debian.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg xvfb x11-utils fontconfig cabextract unzip procps dbus \
      fonts-liberation fonts-urw-base35 \
 && echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections \
 && apt-get install -y --no-install-recommends ttf-mscorefonts-installer \
 && rm -rf /var/lib/apt/lists/*

# Stock Google Chrome from Google's own repository. Chrome 158 is required to match the
# existing reference captures; the exact patch is preferred, latest stable is the fallback.
RUN install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /etc/apt/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update \
 && (apt-get install -y --no-install-recommends google-chrome-stable=158.0.8127.88-1 \
     || apt-get install -y --no-install-recommends google-chrome-stable) \
 && rm -rf /var/lib/apt/lists/*

# Selawik 1.01 (SIL OFL 1.1), Microsoft's metric-compatible Segoe UI substitute.
# The archive checksum is pinned; the font files are installed but NOT aliased by default,
# so the alias is an attributable experiment step (FONTCONFIG_FILE=/opt/sentra/fontconfig/segoe.conf).
ADD --checksum=sha256:3f62c51e05e3b5a1e6241cf92a371f0be2ea1183aa87b30718bbd40832a8d423 \
    https://github.com/microsoft/Selawik/releases/download/1.01/Selawik_Release.zip /tmp/selawik.zip
RUN mkdir -p /usr/share/fonts/truetype/selawik /opt/sentra/fontconfig \
 && unzip -q /tmp/selawik.zip -d /tmp/selawik \
 && install -m 0644 /tmp/selawik/*.ttf /usr/share/fonts/truetype/selawik/ \
 && rm -rf /tmp/selawik /tmp/selawik.zip \
 && fc-cache -f >/dev/null

COPY docker/fontconfig/ /opt/sentra/fontconfig/
COPY docker/entrypoint.sh /opt/sentra/entrypoint.sh
RUN chmod 0755 /opt/sentra/entrypoint.sh

# Dependencies for the harness, baked in so runtime runs need no network.
WORKDIR /work
COPY package.json package-lock.json /work/
RUN npm ci --no-audit --no-fund
COPY . /work

RUN chrome --version > /opt/sentra/CHROME_VERSION \
 && node --version > /opt/sentra/NODE_VERSION \
 && fc-list : family file | sort > /opt/sentra/FONTS.txt \
 && md5sum /usr/share/fonts/truetype/msttcorefonts/*.ttf 2>/dev/null > /opt/sentra/COREFONTS.md5 || true

WORKDIR /work
ENTRYPOINT ["/opt/sentra/entrypoint.sh"]
CMD ["bash"]
