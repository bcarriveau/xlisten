ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.20
FROM ${BUILD_FROM}

# nginx terminates TLS (https + wss) in front of the dependency-free C++ server.
RUN apk add --no-cache nginx libstdc++ libgcc openssl python3

COPY app /tmp/app
# Strip Windows CRLF line endings in case the files were copied via Windows.
RUN find /tmp/app -type f \( -name "*.cpp" -o -name "*.h" -o -name "Makefile" -o -name "*.js" -o -name "*.html" -o -name "*.css" \) -exec sed -i "s/\r$//" {} + \
 && apk add --no-cache --virtual .build g++ make ffmpeg \
 && make -C /tmp/app/server CXXFLAGS="-std=c++17 -O2" \
 && install -D -m 0755 /tmp/app/server/phonesync-server /usr/local/bin/phonesync-server \
 && mkdir -p /opt/phonesync && cp -r /tmp/app/www /opt/phonesync/www \
 && sh /tmp/app/make-safari-video.sh /opt/phonesync/www/safari-video-test.mp4 \
 && apk del .build && rm -rf /tmp/app

COPY rootfs /
RUN find /run.sh /etc -type f \( -name "*.sh" -o -name "run" -o -name "finish" -o -name "*.conf" -o -name "*.template" \) -exec sed -i "s/\r$//" {} + 2>/dev/null; \
    sed -i "s/\r$//" /run.sh && chmod +x /run.sh
CMD [ "/run.sh" ]
