ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.20
FROM ${BUILD_FROM}

# nginx terminates TLS (https + wss) in front of the dependency-free C++ server.
RUN apk add --no-cache nginx libstdc++ libgcc

COPY app /tmp/app
RUN apk add --no-cache --virtual .build g++ make \
 && make -C /tmp/app/server CXXFLAGS="-std=c++17 -O2" \
 && install -D -m 0755 /tmp/app/server/phonesync-server /usr/local/bin/phonesync-server \
 && mkdir -p /opt/phonesync && cp -r /tmp/app/www /opt/phonesync/www \
 && apk del .build && rm -rf /tmp/app

COPY rootfs /
RUN chmod +x /run.sh
CMD [ "/run.sh" ]
