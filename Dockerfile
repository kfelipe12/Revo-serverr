FROM node:20-alpine
WORKDIR /app
COPY package.json server.js ./
ENV PORT=8787 FLUXO_DB=/data/data.json
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "server.js"]
