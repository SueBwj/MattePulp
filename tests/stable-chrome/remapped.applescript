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
        else if operation is "window-bounds" then
            set {x, y} to position of item 1 of windows of chromeProcess
            set {w, h} to size of item 1 of windows of chromeProcess
            return (x as text) & "," & (y as text) & "," & (w as text) & "," & (h as text)
        else if operation is "web-map" then
            return my mapVisibleText(chromeProcess, supplied, capturePath)
        else if operation is "old-remove" then
            return my removeOldCard(chromeProcess, supplied, capturePath)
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
        else if operation is "pagedown" then
            key code 121
        else if operation is "tab" then
            key code 48
        else if operation is "space" then
            key code 49
        else if operation is "picker" then
            my savePicker(my folderPanel(chromeProcess), supplied)
            return "Observed the isolated Chrome native folder sheet."
        else if operation is "choose" then
            keystroke "g" using {command down, shift down}
            set foundNavigation to false
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus during folder navigation."
                try
                    if (count of sheets of my folderPanel(chromeProcess)) > 0 then
                        set foundNavigation to true
                        exit repeat
                    end if
                end try
                delay 0.1
            end repeat
            if not foundNavigation then error "Go to Folder did not appear inside the current native picker."
            keystroke "v" using command down
            set foundSuggestion to false
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus during folder navigation."
                if my hasCurrentFolderSuggestion(chromeProcess, folderName) then
                    set foundSuggestion to true
                    exit repeat
                end if
                delay 0.1
            end repeat
            if not foundSuggestion then
                my savePicker(my folderPanel(chromeProcess), capturePath)
                error "Current Go to Folder panel did not resolve the supplied directory."
            end if
            key code 36
            repeat 40 times
                if not (frontmost of chromeProcess) then error "Chrome lost focus before folder selection."
                try
                    if (count of sheets of my folderPanel(chromeProcess)) is 0 then exit repeat
                end try
                delay 0.1
            end repeat
            if (count of sheets of my folderPanel(chromeProcess)) is not 0 then error "Go to Folder did not close."
            my savePicker(my folderPanel(chromeProcess), capturePath)
            click button "Select" of my folderPanel(chromeProcess)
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

on hasCurrentFolderSuggestion(chromeProcess, folderName)
    tell application "System Events"
        try
            set currentSheet to item 1 of sheets of my folderPanel(chromeProcess)
            set itemCount to count of entire contents of currentSheet
            repeat with itemIndex from 1 to itemCount
                try
                    set currentSheet to item 1 of sheets of my folderPanel(chromeProcess)
                    set itemRole to role of item itemIndex of (entire contents of currentSheet)
                    if itemRole is "AXStaticText" then
                        set currentSheet to item 1 of sheets of my folderPanel(chromeProcess)
                        set itemValue to value of item itemIndex of (entire contents of currentSheet)
                        if itemValue is not missing value then
                            if itemValue ends with folderName or itemValue ends with (folderName & "/") then return true
                        end if
                    end if
                end try
            end repeat
        end try
        return false
    end tell
end hasCurrentFolderSuggestion

on savePicker(panel, capturePath)
    tell application "System Events"
        set {x, y} to position of panel
        set {w, h} to size of panel
    end tell
    if w < 200 or h < 150 then error "The native picker has no visible bounds."
    do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of capturePath
end savePicker


on removeOldCard(chromeProcess, oldName, snapshotPath)
    tell application "System Events"
        set fullTree to my axTree(item 1 of windows of chromeProcess, 0)
        do shell script "/usr/bin/printf %s " & quoted form of fullTree & " > " & quoted form of (snapshotPath & ".full-tree.txt")
        set verifiedCard to missing value
        set verifiedButton to missing value
        set minCount to 100000
        set logText to ""
        repeat with groupItem in entire contents of item 1 of windows of chromeProcess
            try
                if role of groupItem is "AXGroup" then
                    set nestedItems to entire contents of groupItem
                    set foundName to false
                    set headingCount to 0
                    set foundVersion to false
                    set matchingRemove to {}
                    repeat with subItem in nestedItems
                        set subRole to ""
                        set subTitle to ""
                        set subValue to ""
                        try
                            set subRole to role of subItem as text
                        end try
                        try
                            set subTitle to title of subItem as text
                        end try
                        try
                            set subValue to value of subItem as text
                        end try
                        if subRole is "AXHeading" then
                            set headingCount to headingCount + 1
                            if subTitle is oldName or subValue is oldName then set foundName to true
                        end if
                        if subTitle contains "0.1.1" or subValue contains "0.1.1" then set foundVersion to true
                        if subRole is "AXButton" and subTitle is "Remove" then set end of matchingRemove to subItem
                    end repeat
                    if foundName and headingCount is 1 and foundVersion and (count of matchingRemove) is 1 then
                        set logText to logText & "verified group with " & (count of nestedItems) & " elements; "
                        if (count of nestedItems) < minCount then
                            set minCount to count of nestedItems
                            set verifiedCard to groupItem
                            set verifiedButton to item 1 of matchingRemove
                        end if
                    end if
                end if
            end try
        end repeat
        if verifiedCard is missing value then error "No native AX group proved old name, version 0.1.1, and exactly one Remove button together."
        set treeText to my axTree(verifiedCard, 0)
        do shell script "/usr/bin/printf %s " & quoted form of treeText & " > " & quoted form of (snapshotPath & ".card-tree.txt")
        if not (frontmost of chromeProcess) then error "Chrome lost focus before removing old source extension."
        click verifiedButton
        set confirmation to missing value
        repeat 40 times
            set possible to entire contents of item 1 of windows of chromeProcess
            repeat with candidate in possible
                try
                    if role of candidate is "AXDialog" or role of candidate is "AXSheet" then
                        set joined to ""
                        set removeButtons to {}
                        repeat with confirmItem in entire contents of candidate
                            try
                                set joined to joined & " " & (title of confirmItem as text)
                            end try
                            try
                                set joined to joined & " " & (value of confirmItem as text)
                            end try
                            try
                                if role of confirmItem is "AXButton" and title of confirmItem is "Remove" then set end of removeButtons to confirmItem
                            end try
                        end repeat
                        if joined contains oldName and (count of removeButtons) is 1 then set confirmation to item 1 of removeButtons
                    end if
                end try
            end repeat
            if confirmation is not missing value then exit repeat
            delay 0.1
        end repeat
        if confirmation is missing value then error "No native removal confirmation identified for old extension."
        set activeWindow to item 1 of windows of chromeProcess
        set {x, y} to position of activeWindow
        set {w, h} to size of activeWindow
        do shell script "/usr/sbin/screencapture -x -R " & x & "," & y & "," & w & "," & h & " " & quoted form of snapshotPath
        click confirmation
        return logText & "native named removal confirmation clicked"
    end tell
end removeOldCard

on axTree(nodeItem, depth)
    tell application "System Events"
        set roleText to ""
        set titleText to ""
        set valueText to ""
        try
            set roleText to role of nodeItem as text
        end try
        try
            set titleText to title of nodeItem as text
        end try
        try
            set valueText to value of nodeItem as text
        end try
        set indentText to ""
        repeat depth times
            set indentText to indentText & "  "
        end repeat
        set outputText to indentText & roleText & " | title=" & titleText & " | value=" & valueText & linefeed
        try
            repeat with childItem in UI elements of nodeItem
                set outputText to outputText & my axTree(childItem, depth + 1)
            end repeat
        end try
        return outputText
    end tell
end axTree

on mapVisibleText(chromeProcess, mappingSpec, recordPath)
    set oldDelimiters to AppleScript's text item delimiters
    set AppleScript's text item delimiters to "|"
    set pieces to text items of mappingSpec
    set AppleScript's text item delimiters to oldDelimiters
    if (count of pieces) is not 8 then error "Invalid mapping specification."
    set wantedTitle to item 1 of pieces
    set wantedText to item 2 of pieces
    set textX to item 3 of pieces as real
    set textY to item 4 of pieces as real
    set textW to item 5 of pieces as real
    set textH to item 6 of pieces as real
    set viewW to item 7 of pieces as real
    set viewH to item 8 of pieces as real
    set mappingLog to "frontmost PID verified; title=" & wantedTitle & "; viewport=" & viewW & "," & viewH & "; body=" & textX & "," & textY & "," & textW & "," & textH & linefeed
    set matches to {}
    tell application "System Events"
        if not (frontmost of chromeProcess) then error "Test Chrome is not frontmost."
        repeat with area in entire contents of item 1 of windows of chromeProcess
            try
                if role of area is "AXWebArea" then
                    set areaTitle to ""
                    try
                        set areaTitle to title of area as text
                    end try
                    set {areaX, areaY} to position of area
                    set {areaW, areaH} to size of area
                    set mappingLog to mappingLog & "AXWebArea title=" & areaTitle & "; bounds=" & areaX & "," & areaY & "," & areaW & "," & areaH & linefeed
                    if areaTitle is wantedTitle and (my absoluteValue(areaW - viewW) < 5) and (my absoluteValue(areaH - viewH) < 5) then
                        repeat with bodyItem in entire contents of area
                            try
                                if role of bodyItem is "AXStaticText" then
                                    set bodyText to ""
                                    try
                                        set bodyText to value of bodyItem as text
                                    end try
                                    if bodyText does not contain wantedText then
                                        try
                                            set bodyText to title of bodyItem as text
                                        end try
                                    end if
                                    if bodyText contains wantedText then
                                        set {bodyX, bodyY} to position of bodyItem
                                        set {bodyW, bodyH} to size of bodyItem
                                        set mappingLog to mappingLog & "  matching native body bounds=" & bodyX & "," & bodyY & "," & bodyW & "," & bodyH & linefeed
                                        set screenX1 to areaX + textX + 3
                                        set screenX2 to areaX + textX + textW - 3
                                        set screenY to areaY + textY + textH / 2
                                        if screenX1 ≥ bodyX - 3 and screenX2 ≤ bodyX + bodyW + 3 and screenY ≥ bodyY - 3 and screenY ≤ bodyY + bodyH + 3 then
                                            set end of matches to ((areaX as text) & "," & (areaY as text) & "," & (areaW as text) & "," & (areaH as text))
                                        end if
                                    end if
                                end if
                            end try
                        end repeat
                    end if
                end if
            end try
        end repeat
        set mappingLog to mappingLog & "Matching native body candidates=" & (count of matches) & linefeed
        do shell script "/usr/bin/printf %s " & quoted form of mappingLog & " > " & quoted form of recordPath
        if (count of matches) is not 1 then error "No unique native body and viewport mapping; no pointer input sent."
        if not (frontmost of chromeProcess) then error "Test Chrome lost frontmost status."
        return item 1 of matches
    end tell
end mapVisibleText

on absoluteValue(numberValue)
    if numberValue < 0 then return -numberValue
    return numberValue
end absoluteValue
