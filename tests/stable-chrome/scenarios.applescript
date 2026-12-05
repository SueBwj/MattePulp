on run argv
    local diagnosticRecords
    if item 1 of argv is "record-self-test" then
        tell application "System Events"
            set diagnosticRecords to {"window=RFC 9110: HTTP Semantics - Google Chrome; focus=AXTextField:Address and search bar" & linefeed}
            set end of diagnosticRecords to ("AXPopUpButton | Extensions | Extensions" & linefeed)
            set end of diagnosticRecords to ("AXButton | Reload | Reload" & linefeed)
            return diagnosticRecords as text
        end tell
    end if
    set operation to item 1 of argv
    set targetPid to item 2 of argv as integer
    set supplied to item 3 of argv
    set capturePath to item 4 of argv
    if operation is "url" then set the clipboard to supplied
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
        else if operation is "url" then
            keystroke "l" using command down
            set focusedAddress to false
            repeat 40 times
                set focusedElement to value of attribute "AXFocusedUIElement" of chromeProcess
                try
                    if description of focusedElement is "Address and search bar" then
                        set focusedAddress to true
                        exit repeat
                    end if
                end try
                delay 0.1
            end repeat
            if not focusedAddress then error "Address bar did not receive focus."
            keystroke "v" using command down
            key code 36
        else if operation is "reload" then
            keystroke "r" using command down
        else if operation is "confirm" then
            key code 36
        else if operation is "observe" then
            set activeWindow to item 1 of windows of chromeProcess
            set focusedElement to value of attribute "AXFocusedUIElement" of chromeProcess
            set focusDescription to ""
            set focusRole to ""
            try
                set focusDescription to description of focusedElement as text
                set focusRole to role of focusedElement as text
            end try
            set {x, y} to position of activeWindow
            set {w, h} to size of activeWindow
            if w < 200 or h < 150 then error "Test window has invalid bounds."
            do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of supplied
            set diagnosticRecords to {"window=" & (name of activeWindow as text) & "; focus=" & focusRole & ":" & focusDescription & linefeed}
            set itemsInWindow to entire contents of activeWindow
            repeat with itemInWindow in itemsInWindow
                set itemRole to ""
                set itemDescription to ""
                set itemTitle to ""
                try
                    set itemRole to role of itemInWindow as text
                end try
                try
                    set itemDescription to description of itemInWindow as text
                end try
                try
                    set itemTitle to title of itemInWindow as text
                end try
                if itemRole starts with "AX" then set end of diagnosticRecords to (itemRole & " | " & itemDescription & " | " & itemTitle & linefeed)
            end repeat
            return diagnosticRecords as text
        else if operation is "action" then
            set candidates to entire contents of item 1 of windows of chromeProcess
            set foundButton to missing value
            set labels to {}
            repeat with candidate in candidates
                set r to ""
                set d to ""
                set t to ""
                try
                    set r to role of candidate as text
                end try
                try
                    set d to description of candidate as text
                end try
                try
                    set t to title of candidate as text
                end try
                if r starts with "AX" then set end of labels to (r & ":" & d & ":" & t & " | ")
                if r is "AXPopUpButton" and (d contains supplied or t contains supplied) then set foundButton to candidate
            end repeat
            if foundButton is missing value then error "Toolbar accessibility elements: " & (labels as text)
            click foundButton
            return
        else if operation is "selectall" then
            keystroke "a" using command down
        else if operation is "pagedown" then
            key code 121
        else if operation is "enter" then
            key code 36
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
