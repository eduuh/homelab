# activity.eduuh.com: the app, built, in front of the nginx that also proxies its requests
# (cluster/apps/activity/default.conf.template, mounted by cluster/apps/activity.yaml).
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.30-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
COPY --from=build /app/dist /usr/share/nginx/html
