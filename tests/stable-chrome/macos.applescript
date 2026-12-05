on run argv
    set operation to item 1 of argv
    set targetPid to item 2 of argv as integer
    set supplied to item 3 of argv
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
        else if operation is "tab" then
            key code 48
        else if operation is "space" then
            key code 49
        else if operation is "picker" or operation is "capture" then
            if operation is "picker" then
                set panel to my folderPanel(chromeProcess)
            else
                set panel to window 1 of chromeProcess
            end if
            set {x, y} to position of panel
            set {w, h} to size of panel
            if w < 200 or h < 150 then error "The isolated window has no visible bounds."
            do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of supplied
            if operation is "picker" then return "Observed the isolated Chrome native folder sheet."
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
            keystroke supplied
            key code 36
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus before folder selection."
                if (count of sheets of panel) is 0 then exit repeat
                delay 0.1
            end repeat
            if (count of sheets of panel) is not 0 then error "Go to Folder did not close."
            set confirm to first button of panel whose name is "Select" or name is "Open" or name is "Choose"
            click confirm
        else
            error "Unknown native operation: " & operation
        end if
    end tell
end run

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
