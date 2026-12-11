-- Used when pandoc runs without --sandbox (docx and epub output need pandoc's
-- own data files, which the sandbox blocks). It removes everything that could
-- make pandoc read a local file or fetch a URL on behalf of an untrusted document.

local function unsafe(src)
  if src:match("^data:") then return false end
  return src:match("^%a[%w+.-]*:") ~= nil -- any url scheme or drive letter
    or src:sub(1, 1) == "/"
    or src:sub(1, 1) == "\\"
    or src:find("..", 1, true) ~= nil
end

function Image(el)
  if unsafe(el.src) then return {} end
end

-- raw html can reference media that the epub writer would go and fetch
function RawBlock() return {} end
function RawInline() return {} end
