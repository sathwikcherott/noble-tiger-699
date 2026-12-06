FROM node:26-alpine
RUN apk add --no-cache git ffmpeg libwebp-tools python3 make g++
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
CMD ["npm", "start"]
