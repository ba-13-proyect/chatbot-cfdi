# Plataforma CFDI — imagen de ejecución (Node 22, tsx en runtime)
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
# data/ (SQLite WAL + evidencia) va en volumen; nunca en la imagen
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["npx", "tsx", "src/cli/api.ts"]
