on run argv
    set operation to item 1 of argv
    set targetPid to item 2 of argv as integer
    set supplied to item 3 of argv
    set capturePath to item 4 of argv
    if operation is "choose" then
        set the clipboard to (supplied & "/")
        set folderName to do shell script "/usr/bin/basename " & quoted form of supplied
    end if
    if operation is "close" then
        do shell script "/bin/kill -TERM " & targetPid
        return
    end if
    tell application "System Events"
        set chromeProcess to first application process whose unix id is targetPid
        if operation is "open" then
            set frontmost of chromeProcess to true
            repeat 40 times
                if (count of windows of chromeProcess) > 0 and (frontmost of chromeProcess) then exit repeat
                delay 0.1
            end repeat
            if (count of windows of chromeProcess) is 0 then error "Isolated Chrome has no window."
        end if
        if not (frontmost of chromeProcess) then error "Isolated Chrome is not frontmost; no keys were sent."
        if operation is "open" then
            keystroke "l" using command down
            keystroke "chrome://extensions/"
            key code 36
        else if operation is "public" then
            set the clipboard to "https://example.com/"
            keystroke "l" using command down
            keystroke "v" using command down
            key code 36
            delay 2
            my captureWindow(chromeProcess, capturePath)
        else if operation is "toolbar" then
            my clickMattePulpAction(chromeProcess, capturePath)
        else if operation is "tab" then
            key code 48
        else if operation is "space" then
            key code 49
        else if operation is "picker" then
            my savePicker(my folderPanel(chromeProcess), supplied)
            return "Observed the isolated Chrome native folder sheet."
        else if operation is "choose" then
            set panel to my folderPanel(chromeProcess)
            keystroke "g" using {command down, shift down}
            set navigationSheet to missing value
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus during folder navigation."
                set nested to sheets of panel
                if (count of nested) > 0 then
                    set navigationSheet to item 1 of nested
                    exit repeat
                end if
                delay 0.1
            end repeat
            if navigationSheet is missing value then error "Go to Folder did not appear inside the native picker."
            keystroke "v" using command down
            set foundSuggestion to false
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus during folder navigation."
                if my hasFolderSuggestion(navigationSheet, folderName) then
                    set foundSuggestion to true
                    exit repeat
                end if
                delay 0.1
            end repeat
            if not foundSuggestion then
                my savePicker(panel, capturePath)
                error "Go to Folder did not resolve the supplied directory."
            end if
            key code 36
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus before folder selection."
                if (count of sheets of panel) is 0 then exit repeat
                delay 0.1
            end repeat
            if (count of sheets of panel) is not 0 then error "Go to Folder did not close."
            my savePicker(panel, capturePath)
            click button "Select" of panel
        else
            error "Unknown native operation: " & operation
        end if
    end tell
end run

on clickMattePulpAction(chromeProcess, capturePath)
    tell application "System Events"
        set browserWindow to item 1 of (windows of chromeProcess)
        set elements to entire contents of browserWindow
        repeat with entry in elements
            set element to contents of entry
            try
                if role of element is "AXButton" and ((name of element as text) contains "MattePulp" or (description of element as text) contains "MattePulp") then
                    click element
                    delay 0.5
                    my captureWindow(chromeProcess, capturePath)
                    return "Clicked the MattePulp toolbar button in Chrome."
                end if
            end try
        end repeat
        set extensionMenuButton to missing value
        repeat with entry in elements
            set element to contents of entry
            try
                if role of element is "AXButton" and ((name of element as text) contains "Extensions" or (description of element as text) contains "Extensions") then
                    set extensionMenuButton to element
                    exit repeat
                end if
            end try
        end repeat
        if extensionMenuButton is missing value then error "Chrome's Extensions toolbar button was not found."
        click extensionMenuButton
        delay 0.3
        set elements to entire contents of browserWindow
        repeat with entry in elements
            set element to contents of entry
            try
                if ((name of element as text) contains "MattePulp" or (description of element as text) contains "MattePulp") and (role of element is "AXButton" or role of element is "AXMenuItem") then
                    click element
                    delay 0.5
                    my captureWindow(chromeProcess, capturePath)
                    return "Clicked MattePulp in Chrome's native Extensions menu and captured the Chrome window."
                end if
            end try
        end repeat
        error "MattePulp was not found in Chrome's native Extensions menu."
    end tell
end clickMattePulpAction

on captureWindow(chromeProcess, capturePath)
    tell application "System Events"
        set browserWindow to item 1 of (windows of chromeProcess)
        set {x, y} to position of browserWindow
        set {w, h} to size of browserWindow
    end tell
    if w < 400 or h < 300 then error "The isolated Chrome window has no visible bounds."
    do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of capturePath
end captureWindow

on folderPanel(chromeProcess)
    tell application "System Events"
        repeat 40 times
            if not (frontmost of chromeProcess) then error "Chrome lost focus before the native folder picker."
            set browserWindows to windows of chromeProcess
            if (count of browserWindows) > 0 then
                set panels to sheets of item 1 of browserWindows
                if (count of panels) > 0 then return item 1 of panels
            end if
            delay 0.1
        end repeat
        error "Did not observe a native folder sheet in the isolated Chrome window."
    end tell
end folderPanel

on hasFolderSuggestion(navigationSheet, folderName)
    tell application "System Events"
        set chooserContents to entire contents of navigationSheet
        repeat with chooserEntry in chooserContents
            set chooserElement to contents of chooserEntry
            if role of chooserElement is "AXStaticText" then
                set chooserText to value of chooserElement
                if chooserText is not missing value then
                    if chooserText ends with folderName or chooserText ends with (folderName & "/") then return true
                end if
            end if
        end repeat
    end tell
    return false
end hasFolderSuggestion

on savePicker(panel, capturePath)
    tell application "System Events"
        set {x, y} to position of panel
        set {w, h} to size of panel
    end tell
    if w < 200 or h < 150 then error "The native picker has no visible bounds."
    do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of capturePath
end savePicker
