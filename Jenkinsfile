properties([
    disableConcurrentBuilds(),
    buildDiscarder(logRotator(numToKeepStr: '20', artifactNumToKeepStr: '8')),
    copyArtifactPermission('/production/stage-artifact')
])

def preflight = currentBuild.getBuildCauses('org.jenkinsci.plugins.workflow.cps.replay.ReplayCause').size() > 0
timeout(time: 20, unit: 'MINUTES') {
    node('built-in') {
        withEnv(['PATH=/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'COPYFILE_DISABLE=1']) {
            stage('Checkout') {
                deleteDir()
                def revision = checkout scm
                def branch = env.BRANCH_NAME ?: revision.GIT_BRANCH.replaceFirst('^origin/', '')
                if (env.CHANGE_ID || !(branch ==~ /master|(?:feature|fix|refactor|hotfix)\/[a-zA-Z0-9._-]+/)) {
                    error('Unsupported branch or pull request build')
                }
                env.PACKAGE = "pond-${branch.replace('/', '-')}-${revision.GIT_COMMIT.take(12)}.tar.gz"
                env.RELEASE_COMMIT = revision.GIT_COMMIT
                currentBuild.description = "${preflight ? 'Preflight' : 'Production'} · ${branch} · ${revision.GIT_COMMIT.take(12)}"
                sh 'git log -1 --oneline && node --version'
            }
            stage('Test') {
                sh 'npm run check'
            }
            stage('Build') {
                sh 'tar -czf "$PACKAGE" index.html server.mjs'
                sh 'bash deploy/verify.sh "$PACKAGE"'
                sh 'shasum -a 256 "$PACKAGE" > "$PACKAGE.sha256"'
                archiveArtifacts artifacts: "${env.PACKAGE},${env.PACKAGE}.sha256", fingerprint: true
            }
        }
    }
    stage('Deploy') {
        echo(preflight ? 'Validate only, never activate.' : 'Publish this exact build with automatic rollback.')
        build job: '/production/stage-artifact', parameters: [string(name: 'ACTION', value: preflight ? 'preflight' : 'release')]
    }
    stage('Health Check') {
        build job: '/production/stage-artifact', parameters: [string(name: 'ACTION', value: preflight ? 'health' : 'live')]
    }
}
