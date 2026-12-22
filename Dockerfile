FROM node:22-alpine
WORKDIR /app

RUN apk add --no-cache \
    fontconfig \
    ttf-liberation \
    ttf-dejavu \
    font-noto \
    font-noto-georgian \
    font-awesome \
    pango \
    cairo

COPY utils/media/assets/fonts/ /usr/share/fonts/custom/
RUN chmod -R 644 /usr/share/fonts/custom/ && \
    fc-cache -f -v

COPY package.json package-lock.json /app/
RUN npm ci --omit=dev

COPY . /app
CMD ["sh", "prod_start.sh"]
