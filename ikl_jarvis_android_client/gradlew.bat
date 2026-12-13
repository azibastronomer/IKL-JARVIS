@echo off
if "%GRADLE_USER_HOME%"=="" set "GRADLE_USER_HOME=%USERPROFILE%\.gradle"
set "WRAPPER_JAR=%~dp0gradle\wrapper\gradle-wrapper.jar"
if exist "%WRAPPER_JAR%" (
    java -Xmx2048m -jar "%WRAPPER_JAR%" %*
) else (
    gradle %*
)
