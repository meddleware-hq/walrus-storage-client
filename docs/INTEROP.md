# Open standards and interoperability: walrus-storage-client

Walrus storage and asset management for Sui applications.

This page lists what the project speaks today, what is planned, what was considered and does not apply, where someone else can extend it, and what proves each claim. The platform-wide list is [Standards we use](https://meddleware.dev/platform/standards). A row appears there in the same change that turns a standard on.

## Spoken today

- The Walrus and Sui public interfaces
- The upload relay's documented HTTP interface
- The blob list as versioned JSON (published JSON Schema 2020-12) or CSV (RFC 4180, with a spreadsheet-formula guard), RFC 3339 times, round-trip tested

## Planned

- RFC 9457 problem details for relay errors

## Considered, not applicable

- none

## Extension points

- Another relay is a different base URL

## What proves it

- its unit tests
- the localnet harness

_Maintained centrally with the platform's interoperability map; changes go through it so every repository says the same thing._
