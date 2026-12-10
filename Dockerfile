FROM node:22-alpine

# pdftoppm (poppler) für die Umwandlung PDF → ZPL, tzdata für die Uhrzeit des Tagesabschlusses
RUN apk add --no-cache poppler-utils tzdata
ENV TZ=Europe/Berlin \
    NODE_ENV=production \
    VZ_DATA_DIR=/data

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY public ./public
COPY agent ./agent
COPY docs ./docs
COPY README.md ./

RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 8080
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.js"]
