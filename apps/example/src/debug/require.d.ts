// The app's tsconfig loads no Node types. This is the one `require` the app uses (see `index.tsx`).
declare function require(id: './debug/fixture'): unknown
