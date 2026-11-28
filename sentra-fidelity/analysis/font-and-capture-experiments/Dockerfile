FROM --platform=linux/amd64 node:24-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
RUN sed -i 's/Components: main/Components: main contrib/g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends fontconfig xvfb xauth unzip cabextract fonts-liberation2 fonts-croscore fonts-noto-core ca-certificates wget && rm -rf /var/lib/apt/lists/*
COPY analysis/font-and-capture-experiments/assets/chrome.deb /tmp/chrome.deb
RUN echo 'a656b2db00a8cb7f13a1d754f6aad91f84014906452c6dfb7f3ead93035da03b  /tmp/chrome.deb' | sha256sum -c - && apt-get update && apt-get install -y /tmp/chrome.deb && rm /tmp/chrome.deb && rm -rf /var/lib/apt/lists/*
COPY analysis/font-and-capture-experiments/build-tools/wget-curl /tmp/wget-curl
RUN mv /usr/bin/wget /usr/bin/wget.original && install -m755 /tmp/wget-curl /usr/bin/wget && echo 'ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true' | debconf-set-selections && echo 'ttf-mscorefonts-installer msttcorefonts/dlurl string https://phoenixnap.dl.sourceforge.net/project/corefonts/the%20fonts/final/' | debconf-set-selections && apt-get update && apt-get install -y --no-install-recommends ttf-mscorefonts-installer=3.8.1 && mv /usr/bin/wget.original /usr/bin/wget && mkdir -p /opt/experiment-fonts/core /opt/experiment-fonts/clones /opt/experiment-fonts/selawik && cp -a /usr/share/fonts/truetype/msttcorefonts/. /opt/experiment-fonts/core/ && rm -rf /usr/share/fonts/truetype/msttcorefonts && cp -a /usr/share/fonts/truetype/croscore/. /opt/experiment-fonts/clones/ && rm -rf /usr/share/fonts/truetype/croscore && rm -rf /var/lib/apt/lists/*
COPY analysis/font-and-capture-experiments/vendor/Selawik_Release.zip /tmp/selawik.zip
RUN unzip -q /tmp/selawik.zip -d /tmp/selawik && find /tmp/selawik -iname '*.ttf' -exec cp '{}' /opt/experiment-fonts/selawik/ ';' && test -n "$(find /opt/experiment-fonts/selawik -name '*.ttf' -print -quit)" && rm -rf /tmp/selawik* && fc-cache -f && dpkg-query -W > /opt/dpkg-manifest.txt && find /opt/experiment-fonts -type f -exec sha256sum '{}' ';' > /opt/font-manifest.txt
WORKDIR /work
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV CHROME_PATH=/usr/bin/google-chrome
CMD ["node", "--version"]
