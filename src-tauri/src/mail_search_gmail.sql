-- Match message text in either cached representation. Read state comes from
-- the label pages even when only the full body matched the search.
SELECT account,address,provider,id,epoch,subject,sender,NULL AS folder,
       CASE WHEN first_state=last_state THEN first_state WHEN first_state IS NULL THEN body_state END AS unread,
       CASE WHEN first_star=last_star THEN first_star WHEN first_star IS NULL THEN body_star END AS starred
FROM (
  SELECT candidates.*,
         row_number() OVER (PARTITION BY account,id ORDER BY matches DESC,is_body DESC,cache_row DESC) AS choice,
         min(page_state) OVER (PARTITION BY account,id) AS first_state,
         max(page_state) OVER (PARTITION BY account,id) AS last_state,
         max(body_read_state) OVER (PARTITION BY account,id) AS body_state,
         min(page_star) OVER (PARTITION BY account,id) AS first_star,
         max(page_star) OVER (PARTITION BY account,id) AS last_star,
         max(body_star_state) OVER (PARTITION BY account,id) AS body_star
  FROM (
    SELECT a.id AS account, a.address, a.provider, json_extract(hit.value,'$.id') AS id, NULL AS epoch,
           coalesce(json_extract(hit.value,'$.subject'),'') AS subject, coalesce(json_extract(hit.value,'$.from'),'') AS sender,
           (c.kind='body') AS is_body, c.rowid AS cache_row,
           CASE WHEN c.kind='body' THEN CASE json_type(hit.value,'$.starred')
               WHEN 'true' THEN 1 WHEN 'false' THEN 0 END END AS body_star_state,
           CASE WHEN c.kind='page' THEN CASE json_type(hit.value,'$.starred')
               WHEN 'true' THEN 1 WHEN 'false' THEN 0 END END AS page_star,
           CASE WHEN c.kind='body' THEN CASE json_type(hit.value,'$.unread')
               WHEN 'true' THEN 1 WHEN 'false' THEN 0 END END AS body_read_state,
           CASE WHEN c.kind='page' THEN CASE json_type(hit.value,'$.unread')
               WHEN 'true' THEN 1 WHEN 'false' THEN 0 END END AS page_state,
           ((?6='' OR instr(mail_fold_case(json_extract(hit.value,'$.from')),?6)>0)
             AND ((?7='' AND ?8='') OR date(coalesce(json_extract(hit.value,'$.sentAtMs'),
                  nullif(json_extract(hit.value,'$.internalDate'),0))/1000, 'unixepoch','localtime')
                  BETWEEN ?7 AND coalesce(nullif(?8,''),'9999-12-31'))
             AND (?3='' OR instr(mail_fold_case(json_extract(hit.value,'$.subject')),?3)>0
             OR instr(mail_fold_case(json_extract(hit.value,'$.from')),?3)>0
             OR instr(mail_fold_case(json_extract(hit.value,'$.snippet')),?3)>0
             OR instr(mail_fold_case(json_extract(hit.value,'$.plainText')),?3)>0)) AS matches
    FROM accounts a JOIN gmail_cache c ON c.workspace=a.scope AND c.account=a.id
    JOIN json_each(CASE c.kind WHEN 'page' THEN json_extract(c.value,'$.items')
                           WHEN 'body' THEN json_array(json(c.value)) ELSE '[]' END) hit
    WHERE a.scope=?1 AND a.provider='gmail' AND (?2 IS NULL OR a.id=?2)
      AND (?5 IS NULL OR json_extract(hit.value,'$.id') IN (
        SELECT json_extract(member.value,'$.id')
        FROM gmail_cache page JOIN json_each(page.value,'$.items') member
        WHERE page.workspace=?1 AND page.account=?2 AND page.kind='page'
          AND CASE WHEN ?5='INBOX' THEN page.cache_key NOT GLOB 'label:*'
               ELSE instr(page.cache_key,'label:' || ?5 || ':')=1 END
      ))
  ) candidates
) WHERE choice=1 AND matches
