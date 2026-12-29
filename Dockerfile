FROM node:24-alpine

# 设置为中国上海时区，避免容器默认 UTC 导致记录时间少 8 小时
RUN apk add --no-cache tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data
ENV TZ=Asia/Shanghai
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data

EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "--no-warnings", "server.js"]
