FROM node:26-alpine
RUN apk add --no-cache git ffmpeg libwebp-tools python3 make g++ postgresql16-client
ADD https://codeload.github.com/souravkl11/raganork-md/tar.gz/refs/heads/main /tmp/main.tar.gz
RUN git clone --depth 1 -b main https://github.com/souravkl11/raganork-md /rgnk
WORKDIR /rgnk
RUN mkdir -p temp
ENV TZ=Asia/Kolkata
RUN npm install -g --force yarn pm2
RUN yarn install
COPY custom-menu.cjs /opt/custom-menu.cjs
RUN node /opt/custom-menu.cjs /rgnk/plugins/commands.js && node --check /rgnk/plugins/commands.js
ENV AUTO_UPDATE=false
COPY migration.cjs /opt/migration.cjs
RUN node --check /opt/migration.cjs && /usr/libexec/postgresql16/pg_dump --version && /usr/libexec/postgresql16/pg_restore --version
CMD ["sh", "-c", "case \"${JARVIS_MIGRATION_MODE:-normal}\" in normal) exec npm start ;; maintenance|copy) exec node /opt/migration.cjs ;; *) exit 1 ;; esac"]
