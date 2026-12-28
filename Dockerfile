FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293 AS base

WORKDIR /app

RUN apk add --no-cache python3 py3-pip

COPY package.json ./

COPY . .

# Run data integrity validation tests inside build
RUN python3 tests/test_site_integrity.py && python3 tests/test_rti_data.py

RUN chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/ || exit 1

CMD ["python3", "-m", "http.server", "3000", "--bind", "0.0.0.0"]
