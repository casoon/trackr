# @casoon/trackr - Claude Documentation

## Project Overview

Privacy-first, GDPR-native analytics library for static sites.

Core Principles:
- Privacy by Default (no cookies, no persistent IDs)
- Server-First (minimal client, heavy lifting on server)
- Lightweight (client script < 1KB gzipped)
- Self-Hosted (Postgres or API wrapper)

## Coding Guidelines

- No `any`
- Never store raw IPs
- Client script must stay < 1KB
- No cookies, no localStorage
