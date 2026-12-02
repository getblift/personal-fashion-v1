// Shopping clicks from the app and the sales networks report back for them.
export const id = '0002_affiliate';

export const up = /* sql */ `
CREATE TABLE affiliate_clicks (
  id         uuid PRIMARY KEY,
  store      text NOT NULL CHECK (store IN ('ajio', 'amazon', 'flipkart')),
  url        text NOT NULL,
  tracked    boolean NOT NULL,
  user_key   text,                                   -- hashed user key, never an email
  device_id  uuid,
  source     text NOT NULL,                          -- which button: store_button, buy, ...
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX affiliate_clicks_user ON affiliate_clicks (user_key, created_at DESC);

CREATE TABLE affiliate_conversions (
  network     text NOT NULL,
  order_id    text NOT NULL,
  click_id    uuid REFERENCES affiliate_clicks(id) ON DELETE SET NULL,
  status      text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  sale_amount numeric(12,2),
  commission  numeric(12,2),
  currency    text NOT NULL DEFAULT 'INR',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, order_id)
);
CREATE INDEX affiliate_conversions_click ON affiliate_conversions (click_id);
`;

export const down = /* sql */ `
DROP TABLE affiliate_conversions;
DROP TABLE affiliate_clicks;
`;
