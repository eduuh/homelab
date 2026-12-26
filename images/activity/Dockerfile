# activity.eduuh.com: the app, built, in front of the nginx that also proxies its requests
# (cluster/apps/activity/default.conf.template, mounted by cluster/apps/activity.yaml).
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.30-alpine@sha256:caf4e1e032a20f9c3c5e28fc7f25ffd768ad8677b4975c54193075997b3a97e3
COPY --from=build /app/dist /usr/share/nginx/html
