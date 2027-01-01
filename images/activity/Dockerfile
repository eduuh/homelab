# activity.eduuh.com: the app, built, in front of the nginx that also proxies its requests
# (cluster/apps/activity/default.conf.template, mounted by cluster/apps/activity.yaml).
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.31-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
COPY --from=build /app/dist /usr/share/nginx/html
