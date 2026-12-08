// The shopper's tray: products clipped by sharing a link (or a screenshot) into Blift.
// A clip lives 3 days from the last time it was touched, unless it is part of a look (pinned).
export const id = '0003_clips';

export const up = /* sql */ `
CREATE TABLE clips (
  id          uuid PRIMARY KEY,
  owner       text NOT NULL,                 -- 'u:<hashed user key>' or 'd:<device id>' before sign-in
  store       text NOT NULL CHECK (store IN ('myntra', 'flipkart', 'amazon', 'ajio', 'other')),
  product_key text NOT NULL,                 -- store + product ID; merges repeat shares
  url         text NOT NULL,
  title       text,
  brand       text,
  price       numeric(12,2),
  slot        text CHECK (slot IN ('Top', 'Bottom', 'Layer', 'Shoes', 'Dress')),
  image       bytea,                         -- product photo, at most 1.5 MB
  image_type  text,
  status      text NOT NULL CHECK (status IN ('pending', 'ready', 'failed')),
  source      text NOT NULL,                 -- share, paste, screenshot, extension
  attempts    int NOT NULL DEFAULT 0,
  pinned      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  touched_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner, product_key)
);
CREATE INDEX clips_owner ON clips (owner, touched_at DESC);
CREATE INDEX clips_expiry ON clips (touched_at) WHERE NOT pinned;
`;

export const down = /* sql */ `
DROP TABLE clips;
`;
