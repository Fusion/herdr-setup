-- panechat: save the clipboard's image as a PNG file. Prints the path, or "none" when it holds no image.
-- Run: osascript clip.applescript <out.png>   (main.js runs it on paste_other; the app API has no image read)
on run argv
	set out to item 1 of argv
	try
		set png to the clipboard as «class PNGf»
	on error
		return "none"
	end try
	set f to open for access (POSIX file out) with write permission
	try
		set eof f to 0
		write png to f
		close access f
	on error e
		close access f
		error e
	end try
	return out
end run
