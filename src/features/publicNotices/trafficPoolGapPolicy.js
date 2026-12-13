// The pool membership and card are revalidated both on insert and public read.
export function publishedTrafficPool(poolId) {
  return `EXISTS (
    SELECT 1 FROM settings lp,
      json_each(lp.value,'$.trafficPools.pools') pool
    WHERE lp.key='plugin:service-links:policy' AND json_extract(lp.value,'$.enabled')=1
      AND json_extract(pool.value,'$.id')=${poolId}
      AND EXISTS (
        SELECT 1 FROM json_each(pool.value,'$.cards') c
        JOIN servers cs ON cs.id=c.value AND cs.is_hidden='0'
        JOIN json_each(lp.value,'$.cards') card ON json_extract(card.value,'$.nodeId')=c.value
      )
      AND json_array_length(pool.value,'$.members')>0
      AND NOT EXISTS (
        SELECT 1 FROM json_each(pool.value,'$.members') m
        LEFT JOIN servers ms ON ms.id=m.value AND ms.is_hidden='0'
        WHERE ms.id IS NULL
      )
  )`;
}
