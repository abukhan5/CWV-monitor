FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data

# Browsers and browser drivers are not needed: Core Web Vitals come from the
# Chrome UX Report API, so sitespeed.io runs with its browser part switched off.
# No package-lock.json on purpose: the only dependency is pinned to an exact version
# and ships its own npm-shrinkwrap.json, which pins everything below it.
COPY package.json ./
RUN npm install --omit=dev --no-package-lock --ignore-scripts --no-audit --no-fund && npm cache clean --force

COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && mkdir -p /app/data && chown node:node /app/data

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "--max-old-space-size=128", "server.js"]
